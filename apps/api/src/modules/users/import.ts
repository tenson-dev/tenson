import { randomUUID } from "node:crypto";

import { type Database, type FieldCryptoKeyRing, isDeptInDataScope, schema } from "@workspace/db";
import { validationMessage } from "@workspace/shared";
import {
  type AuthzSnapshot,
  DICT_CODES,
  FILE_BIZ_TYPES,
  formatValidationIssue,
  nameFieldSchema,
  optionalPhoneInputSchema,
  SUPER_ADMIN_ROLE_CODE,
  type UserImportRowError,
} from "@workspace/shared";
import { type Locale, type RegionalPreferences, SUPPORTED_LOCALES } from "@workspace/shared/i18n";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { DomainError, extractPgErrorCode, resolveHttpError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  assertRoleGovernableByActor,
  type AuthzService,
  loadRoleBindingsByRoleId,
} from "../authz/service";
import {
  buildExcelImportTemplateBuffer,
  buildTimestampedExcelFileName,
  createImportErrorReportStream,
  ExcelImportError,
  type ExcelImportColumnSpec,
  type FailedImportRowRecord,
  loadExcelDictTranslatorFromDb,
  normalizeExcelHeader,
  type ParsedExcelRow,
  readExcelRowsStream,
  validateXlsxUploadBuffer,
  XLSX_MIME_TYPE,
} from "../excel";
import { hashPassword } from "../sessions/authentication";
import type { FileStorageService } from "../storage";
import type { FileDownloadUrlResponseDto } from "../storage/schema";
import {
  createUserPhoneField,
  emailFieldSchema,
  passwordFieldSchema,
  usernameFieldSchema,
} from "./schema";

const USER_IMPORT_DICT_CODES = [DICT_CODES.USER_STATUS] as const;

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INLINE_ERRORS = 200;
const PASSWORD_HASH_CONCURRENCY = 16;
const USER_INSERT_CHUNK_SIZE = 200;
const ROLE_INSERT_CHUNK_SIZE = 500;

const USER_IMPORT_COLUMNS = [
  {
    key: "username",
    required: true,
    width: 18,
    example: "zhangsan",
  },
  {
    key: "name",
    required: true,
    width: 16,
    example: "",
  },
  {
    key: "email",
    required: true,
    width: 28,
    example: "zhangsan@example.com",
  },
  {
    key: "phone",
    required: false,
    width: 18,
    example: "13800138000",
    textFormat: true,
  },
  {
    key: "password",
    required: true,
    width: 18,
    example: "InitPass123!",
    textFormat: true,
  },
  {
    key: "dept",
    required: true,
    width: 22,
    example: "",
    textFormat: true,
  },
  {
    key: "roleCodes",
    required: false,
    width: 24,
    example: "",
    textFormat: true,
  },
  {
    key: "status",
    required: false,
    width: 12,
    example: "",
    dictCode: DICT_CODES.USER_STATUS,
  },
] as const;

function getUserImportColumns(locale: Locale): ExcelImportColumnSpec[] {
  const t = createApiTranslator(locale);
  return USER_IMPORT_COLUMNS.map((column) => ({
    ...column,
    header: t(`excel.${column.key}`),
    description: t(
      column.key === "dept" ? "excel.departmentDescription" : `excel.${column.key}Description`,
    ),
    example: column.key === "name" ? t("excel.exampleName") : column.example,
  }));
}

const USER_IMPORT_REQUIRED_HEADERS = USER_IMPORT_COLUMNS.filter((column) => column.required).map(
  (column) => column.key,
);
const HEADER_ALIASES = new Map(
  SUPPORTED_LOCALES.flatMap((locale) =>
    getUserImportColumns(locale).flatMap(({ key, header }) => [
      [key.toLowerCase(), key] as const,
      [normalizeExcelHeader(header).toLowerCase(), key] as const,
    ]),
  ),
);

export const userImportRowSchema = z.object({
  username: usernameFieldSchema.transform((v) => v.toLowerCase()),
  name: nameFieldSchema,
  email: z
    .string()
    .trim()
    .pipe(emailFieldSchema)
    .transform((v) => v.toLowerCase()),
  phone: optionalPhoneInputSchema.transform((value) => (value === "" ? null : value)),
  password: passwordFieldSchema,
  dept: z.string().trim().min(1, validationMessage("validation.departmentMissing")),
  roleCodes: z
    .string()
    .trim()
    .transform((raw) => {
      if (!raw) return [] as string[];
      return Array.from(
        new Set(
          raw
            .split(/[,，、;；\s]+/)
            .map((code) => code.trim())
            .filter(Boolean),
        ),
      );
    }),
  statusRaw: z.string().trim(),
});

export type { UserImportRowError };

export type UserImportExecutionResult =
  | {
      readonly ok: true;
      readonly totalRows: number;
      readonly importedCount: number;
    }
  | {
      readonly ok: false;
      readonly totalRows: number;
      readonly failedRowCount: number;
      readonly errorCount: number;
      readonly errors: readonly UserImportRowError[];
      readonly errorsTruncated: boolean;
      readonly errorReportFileId: number | null;
      readonly errorReportFileName: string | null;
    };

function extractRowRawInput(row: ParsedExcelRow) {
  return {
    username: row.cells.username ?? "",
    name: row.cells.name ?? "",
    email: row.cells.email ?? "",
    phone: row.cells.phone ?? "",
    password: row.cells.password ?? "",
    dept: row.cells.dept ?? "",
    roleCodes: row.cells.roleCodes ?? "",
    statusRaw: row.cells.status ?? "",
  };
}

async function hashPasswordsInBatches(passwords: readonly string[]): Promise<string[]> {
  const results: string[] = [];
  for (let i = 0; i < passwords.length; i += PASSWORD_HASH_CONCURRENCY) {
    const slice = passwords.slice(i, i + PASSWORD_HASH_CONCURRENCY);
    const hashed = await Promise.all(slice.map((pwd) => hashPassword(pwd)));
    results.push(...hashed);
  }
  return results;
}

export interface UserImportServiceDeps {
  readonly db: Database;
  readonly authzService: AuthzService;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly fileStorage: FileStorageService;
}

interface ImportUsersInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
  readonly maxRows?: number;
  readonly maxFileSizeBytes?: number;
}

interface ValidatedImportUser {
  readonly rowNumber: number;
  readonly username: string;
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  readonly password: string;
  readonly deptId: number;
  readonly roleIds: number[];
  readonly banned: boolean;
}

async function parseImportWorkbook(
  input: ImportUsersInput,
  locale: Locale,
): Promise<readonly ParsedExcelRow[]> {
  try {
    validateXlsxUploadBuffer({
      fileName: input.fileName,
      mimeType: input.mimeType,
      buffer: input.buffer,
      maxSizeBytes: input.maxFileSizeBytes,
    });
    const parsedWorkbook = await readExcelRowsStream({
      buffer: input.buffer,
      requiredHeaders: USER_IMPORT_REQUIRED_HEADERS,
      headerAliases: HEADER_ALIASES,
      headerLabels: new Map(getUserImportColumns(locale).map((col) => [col.key, col.header])),
      locale,
      maxRows: input.maxRows,
    });
    return parsedWorkbook.rows;
  } catch (error) {
    if (error instanceof ExcelImportError) {
      throw DomainError.badRequest(error.messageKey, error.messageParams);
    }
    throw error;
  }
}

export function createUserImportService(deps: UserImportServiceDeps) {
  const { db, authzService, fieldCryptoKeyRing, fileStorage } = deps;
  const phoneField = createUserPhoneField(fieldCryptoKeyRing);

  async function preloadImportContext(rows: readonly ParsedExcelRow[], locale: Locale) {
    // Preload reference catalogs in parallel once for the entire batch
    const [dictTranslator, deptRows, roleRows] = await Promise.all([
      loadExcelDictTranslatorFromDb(db, USER_IMPORT_DICT_CODES, locale),
      db
        .select({
          id: schema.sysDepartments.id,
          name: schema.sysDepartments.name,
          path: schema.sysDepartments.path,
          status: schema.sysDepartments.status,
        })
        .from(schema.sysDepartments),
      db
        .select({
          id: schema.sysRoles.id,
          code: schema.sysRoles.code,
          name: schema.sysRoles.name,
          dataScope: schema.sysRoles.dataScope,
        })
        .from(schema.sysRoles),
    ]);

    const deptById = new Map(deptRows.map((d) => [d.id, d]));
    const deptsByName = Map.groupBy(deptRows, (d) => d.name.trim().toLowerCase());
    const roleByCode = new Map(roleRows.map((r) => [r.code.trim().toLowerCase(), r]));

    // Collect normalized candidate usernames/emails for one batched DB duplicate lookup
    const candidateUsernames = new Set<string>();
    const candidateEmails = new Set<string>();
    for (const row of rows) {
      const raw = extractRowRawInput(row);
      if (raw.username.trim()) candidateUsernames.add(raw.username.trim().toLowerCase());
      if (raw.email.trim()) candidateEmails.add(raw.email.trim().toLowerCase());
    }

    const [roleBindings, existingUsernameRows, existingEmailRows] = await Promise.all([
      loadRoleBindingsByRoleId(
        db,
        roleRows.map((r) => r.id),
      ),
      candidateUsernames.size > 0
        ? db
            .select({ username: schema.user.username })
            .from(schema.user)
            .where(inArray(schema.user.username, Array.from(candidateUsernames)))
        : Promise.resolve([]),
      candidateEmails.size > 0
        ? db
            .select({ email: schema.user.email })
            .from(schema.user)
            .where(inArray(schema.user.email, Array.from(candidateEmails)))
        : Promise.resolve([]),
    ]);

    const existingUsernames = new Set(
      existingUsernameRows
        .map((r) => r.username?.toLowerCase())
        .filter((v): v is string => Boolean(v)),
    );
    const existingEmails = new Set(existingEmailRows.map((r) => r.email.toLowerCase()));

    return {
      dictTranslator,
      deptById,
      deptsByName,
      roleByCode,
      roleBindings,
      existingUsernames,
      existingEmails,
    };
  }

  async function validateImportRows(
    rows: readonly ParsedExcelRow[],
    context: Awaited<ReturnType<typeof preloadImportContext>>,
    actor: AuthzSnapshot,
    locale: Locale,
  ) {
    const translate = createApiTranslator(locale);
    const headerLabels = new Map(
      getUserImportColumns(locale).map((column) => [column.key, column.header]),
    );
    const {
      dictTranslator,
      deptById,
      deptsByName,
      roleByCode,
      roleBindings,
      existingUsernames,
      existingEmails,
    } = context;

    const seenUsernameRow = new Map<string, number>();
    const seenEmailRow = new Map<string, number>();
    const deptScopeCache = new Map<number, boolean>();
    const roleGovernableCache = new Map<string, string | null>();

    const allErrors: UserImportRowError[] = [];
    const rowErrorsMap = new Map<number, string[]>();
    const validatedUsers: ValidatedImportUser[] = [];

    const pushError = (rowNumber: number, field: string, value: string, message: string): void => {
      const fieldLabel = headerLabels.get(field) ?? field;
      const safeValue = field === "password" ? (value ? "******" : "") : value.slice(0, 120);
      allErrors.push({
        rowNumber,
        field,
        fieldLabel,
        value: safeValue,
        message,
      });
      const list = rowErrorsMap.get(rowNumber) ?? [];
      list.push(`[${fieldLabel}] ${message}`);
      rowErrorsMap.set(rowNumber, list);
    };

    for (const row of rows) {
      const raw = extractRowRawInput(row);
      const parsed = userImportRowSchema.safeParse(raw);
      let rowHasError = false;

      if (!parsed.success) {
        rowHasError = true;
        for (const issue of parsed.error.issues) {
          const key = String(issue.path[0] ?? "row");
          const rawVal = key in raw ? String(raw[key as keyof typeof raw] ?? "") : "";
          pushError(
            row.rowNumber,
            key,
            rawVal,
            formatValidationIssue(issue, locale, translate, rawVal),
          );
        }
      }

      // Validate status via Dictionary reverse lookup even if other fields had issues
      let banned = false;
      if (raw.statusRaw.trim().length > 0) {
        const dictLookup = dictTranslator.toValue(DICT_CODES.USER_STATUS, raw.statusRaw);
        if (!dictLookup.ok) {
          rowHasError = true;
          const allowedText =
            dictLookup.allowedLabels.length > 0
              ? translate("excel.statusAllowed", { values: dictLookup.allowedLabels.join(" / ") })
              : translate("excel.noStatusValues");
          pushError(
            row.rowNumber,
            "status",
            raw.statusRaw,
            translate("excel.statusInvalid", { status: raw.statusRaw, allowed: allowedText }),
          );
        } else if (dictLookup.value === "disabled") {
          banned = true;
        } else if (dictLookup.value !== "active") {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "status",
            raw.statusRaw,
            translate("excel.statusUnsupported", { status: dictLookup.value }),
          );
        }
      }

      if (!parsed.success) {
        continue;
      }

      const data = parsed.data;

      // Intra-file & DB duplicate checks for username and email
      const firstUsernameRow = seenUsernameRow.get(data.username);
      if (firstUsernameRow !== undefined) {
        rowHasError = true;
        pushError(
          row.rowNumber,
          "username",
          data.username,
          translate("excel.usernameRepeated", { row: firstUsernameRow }),
        );
      } else {
        seenUsernameRow.set(data.username, row.rowNumber);
        if (existingUsernames.has(data.username)) {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "username",
            data.username,
            translate("excel.usernameExists", { username: data.username }),
          );
        }
      }

      const firstEmailRow = seenEmailRow.get(data.email);
      if (firstEmailRow !== undefined) {
        rowHasError = true;
        pushError(
          row.rowNumber,
          "email",
          data.email,
          translate("excel.emailRepeated", { row: firstEmailRow }),
        );
      } else {
        seenEmailRow.set(data.email, row.rowNumber);
        if (existingEmails.has(data.email)) {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "email",
            data.email,
            translate("excel.emailExists", { email: data.email }),
          );
        }
      }

      // Department resolution (by numeric ID or unique name) & Data Scope guard
      const trimmedDeptInput = data.dept.trim();
      let dept = /^\d+$/.test(trimmedDeptInput)
        ? deptById.get(Number(trimmedDeptInput))
        : undefined;
      let deptAmbiguous = false;

      if (!dept) {
        const matches = deptsByName.get(trimmedDeptInput.toLowerCase()) ?? [];
        if (matches.length === 1) {
          dept = matches[0];
        } else if (matches.length > 1) {
          deptAmbiguous = true;
        }
      }

      if (deptAmbiguous) {
        rowHasError = true;
        pushError(
          row.rowNumber,
          "dept",
          data.dept,
          translate("excel.departmentAmbiguous", { name: data.dept }),
        );
      } else if (!dept) {
        rowHasError = true;
        pushError(
          row.rowNumber,
          "dept",
          data.dept,
          translate("excel.departmentMissing", { name: data.dept }),
        );
      } else if (dept.status === "disabled") {
        rowHasError = true;
        pushError(
          row.rowNumber,
          "dept",
          data.dept,
          translate("excel.departmentDisabled", { name: dept.name, id: dept.id }),
        );
      } else {
        let allowed = deptScopeCache.get(dept.id);
        if (allowed === undefined) {
          allowed = await isDeptInDataScope(db, actor, dept.id, { allowOwnDeptForSelf: true });
          deptScopeCache.set(dept.id, allowed);
        }
        if (!allowed) {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "dept",
            data.dept,
            translate("excel.departmentOutsideScope", { name: dept.name, id: dept.id }),
          );
        }
      }

      // Role resolution & anti-privilege-escalation guard
      const resolvedRoleIds: number[] = [];
      for (const roleCode of data.roleCodes) {
        const role = roleByCode.get(roleCode.toLowerCase());
        if (!role) {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "roleCodes",
            roleCode,
            translate("excel.roleMissing", { code: roleCode }),
          );
          continue;
        }

        if (!actor.isSuperAdmin) {
          const cacheKey = `${role.id}:${dept?.id ?? "none"}`;
          let denialReason = roleGovernableCache.get(cacheKey);
          if (denialReason === undefined) {
            try {
              await assertRoleGovernableByActor(db, actor, role, roleBindings.get(role.id), {
                anchor: dept
                  ? {
                      targetDeptId: dept.id,
                      targetDeptPath: dept.path,
                      targetUserId: "__new__",
                    }
                  : undefined,
              });
              denialReason = null;
            } catch (err) {
              denialReason = resolveHttpError(err, locale).message;
            }
            roleGovernableCache.set(cacheKey, denialReason);
          }

          if (denialReason !== null) {
            rowHasError = true;
            pushError(
              row.rowNumber,
              "roleCodes",
              roleCode,
              role.code === SUPER_ADMIN_ROLE_CODE
                ? denialReason
                : translate("excel.roleOutsideScope", { role: role.name, reason: denialReason }),
            );
            continue;
          }
        }

        resolvedRoleIds.push(role.id);
      }

      if (!rowHasError && dept) {
        validatedUsers.push({
          rowNumber: row.rowNumber,
          username: data.username,
          name: data.name,
          email: data.email,
          phone: data.phone,
          password: data.password,
          deptId: dept.id,
          roleIds: resolvedRoleIds,
          banned,
        });
      }
    }

    return { validatedUsers, allErrors, rowErrorsMap };
  }

  async function emitImportValidationFailure(
    input: ImportUsersInput,
    rows: readonly ParsedExcelRow[],
    allErrors: readonly UserImportRowError[],
    rowErrorsMap: ReadonlyMap<number, string[]>,
    actor: AuthzSnapshot & { readonly deptId: number },
    preferences: RegionalPreferences,
  ): Promise<UserImportExecutionResult> {
    const t = createApiTranslator(preferences.locale);
    const failedRows: FailedImportRowRecord[] = [];
    for (const row of rows) {
      const reasons = rowErrorsMap.get(row.rowNumber);
      if (reasons && reasons.length > 0) {
        failedRows.push({
          rowNumber: row.rowNumber,
          cells: row.cells,
          errorSummary: reasons.join(preferences.locale === "en-US" ? "; " : "；"),
        });
      }
    }

    let errorReportFileId: number | null = null;
    let errorReportFileName: string | null = null;

    if (fileStorage.isConfigured) {
      const reportFileName = buildTimestampedExcelFileName(
        t("excel.reportFile"),
        preferences.timezone,
      );
      const { stream, completion } = createImportErrorReportStream({
        columns: getUserImportColumns(preferences.locale).map((col) => ({
          key: col.key,
          header: col.header,
          width: col.width,
          sanitizeValue: col.key === "password" ? (v) => (v ? "******" : "") : undefined,
        })),
        failedRows,
        preferences,
      });

      const [managedFile] = await Promise.all([
        fileStorage.createManagedFileFromStream({
          originalName: reportFileName,
          mimeType: XLSX_MIME_TYPE,
          extension: ".xlsx",
          bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
          deptId: actor.deptId,
          createdBy: actor.userId,
          expiresAt: new Date(Date.now() + ERROR_REPORT_TTL_MS),
          body: stream,
        }),
        completion,
      ]);

      errorReportFileId = managedFile.id;
      errorReportFileName = managedFile.originalName;
    }

    recordAuditDiff({
      before: null,
      after: {
        status: "validation_failed",
        fileName: input.fileName,
        totalRows: rows.length,
        failedRowCount: failedRows.length,
        errorCount: allErrors.length,
        errorReportFileId,
      },
    });

    return {
      ok: false,
      totalRows: rows.length,
      failedRowCount: failedRows.length,
      errorCount: allErrors.length,
      errors: allErrors.slice(0, MAX_INLINE_ERRORS),
      errorsTruncated: allErrors.length > MAX_INLINE_ERRORS,
      errorReportFileId,
      errorReportFileName,
    };
  }

  async function persistValidatedImportUsers(
    validatedUsers: readonly ValidatedImportUser[],
    input: ImportUsersInput,
    totalRows: number,
    actor: AuthzSnapshot,
  ): Promise<UserImportExecutionResult> {
    // Prepare password hashes and encrypted phones outside DB transaction
    const passwordHashes = await hashPasswordsInBatches(
      validatedUsers.map((item) => item.password),
    );
    const now = new Date();

    const preparedUsers = validatedUsers.map((item, idx) => {
      const userId = randomUUID();
      const sealedPhone = phoneField.seal(item.phone);
      return {
        userId,
        userRow: {
          id: userId,
          name: item.name,
          email: item.email,
          emailVerified: true,
          username: item.username,
          displayUsername: item.username,
          role: "user",
          banned: item.banned,
          banReason: item.banned ? "批量导入初始停用" : null,
          deptId: item.deptId,
          phoneEncrypted: sealedPhone.encrypted,
          phoneHash: sealedPhone.hash,
          createdBy: actor.userId,
          createdAt: now,
          updatedAt: now,
        },
        accountRow: {
          id: randomUUID(),
          accountId: userId,
          providerId: "credential",
          userId,
          password: passwordHashes[idx]!,
          createdAt: now,
          updatedAt: now,
        },
        roleBindings: item.roleIds.map((roleId) => ({
          userId,
          roleId,
        })),
      };
    });

    try {
      await authzService.withTransaction(async (tx) => {
        for (let i = 0; i < preparedUsers.length; i += USER_INSERT_CHUNK_SIZE) {
          const chunk = preparedUsers.slice(i, i + USER_INSERT_CHUNK_SIZE);
          await tx.insert(schema.user).values(chunk.map((item) => item.userRow));
          await tx.insert(schema.account).values(chunk.map((item) => item.accountRow));
        }

        const allRoleRows = preparedUsers.flatMap((item) => item.roleBindings);
        for (let i = 0; i < allRoleRows.length; i += ROLE_INSERT_CHUNK_SIZE) {
          const chunk = allRoleRows.slice(i, i + ROLE_INSERT_CHUNK_SIZE);
          await tx.insert(schema.sysUserRoles).values(chunk);
        }
      });
    } catch (error) {
      if (extractPgErrorCode(error) === "23505") {
        throw DomainError.conflict("errors.importConflict");
      }
      throw error;
    }

    // Audit Log records only safe summary (never plaintext passwords or unmasked phones)
    recordAuditDiff({
      before: null,
      after: {
        status: "succeeded",
        fileName: input.fileName,
        totalRows,
        importedCount: preparedUsers.length,
        usernamesSample: validatedUsers.slice(0, 20).map((u) => u.username),
      },
    });

    return {
      ok: true,
      totalRows,
      importedCount: preparedUsers.length,
    };
  }

  return {
    async generateTemplate(actor: AuthzSnapshot, locale: Locale) {
      const t = createApiTranslator(locale);
      const [dictTranslator, allDepts, allRoles] = await Promise.all([
        loadExcelDictTranslatorFromDb(db, USER_IMPORT_DICT_CODES, locale),
        db
          .select({
            id: schema.sysDepartments.id,
            name: schema.sysDepartments.name,
            status: schema.sysDepartments.status,
          })
          .from(schema.sysDepartments)
          .where(eq(schema.sysDepartments.status, "active"))
          .orderBy(asc(schema.sysDepartments.sortOrder), asc(schema.sysDepartments.id)),
        db
          .select({
            code: schema.sysRoles.code,
            name: schema.sysRoles.name,
          })
          .from(schema.sysRoles)
          .orderBy(asc(schema.sysRoles.id)),
      ]);

      const scopedDepts: Array<{ id: number; name: string }> = [];
      for (const dept of allDepts) {
        if (scopedDepts.length >= 8) break;
        const allowed = await isDeptInDataScope(db, actor, dept.id, { allowOwnDeptForSelf: true });
        if (allowed) {
          scopedDepts.push({ id: dept.id, name: dept.name });
        }
      }

      const visibleRoleExamples = allRoles
        .filter((role) => actor.isSuperAdmin || role.code !== SUPER_ADMIN_ROLE_CODE)
        .slice(0, 8)
        .map((role) => `${role.code}（${role.name}）`);

      const defaultDeptName = scopedDepts[0]?.name ?? "";
      const scopedDeptHints = scopedDepts.map((d) => `${d.name}（ID: ${d.id}）`);
      const columnsWithHints: ExcelImportColumnSpec[] = getUserImportColumns(locale).map((col) => {
        if (col.key === "dept") {
          return {
            ...col,
            example: defaultDeptName,
            extraHint:
              scopedDeptHints.length > 0
                ? t("excel.departmentHint", { examples: scopedDeptHints.join(" / ") })
                : undefined,
          };
        }
        if (col.key === "roleCodes") {
          return {
            ...col,
            extraHint:
              visibleRoleExamples.length > 0
                ? t("excel.roleHint", { examples: visibleRoleExamples.join(" / ") })
                : undefined,
          };
        }
        return col.key === "status"
          ? { ...col, example: dictTranslator.toLabel(DICT_CODES.USER_STATUS, "active") }
          : col;
      });

      const buffer = await buildExcelImportTemplateBuffer({
        dataSheetName: t("excel.importSheet"),
        columns: columnsWithHints,
        dictTranslator,
        extraNotes: [
          { title: t("excel.atomicTitle"), detail: t("excel.atomicDetail") },
          { title: t("excel.scopeTitle"), detail: t("excel.scopeDetail") },
        ],
        locale,
      });

      return { buffer, fileName: t("excel.templateFile") + ".xlsx" };
    },

    async importUsersFromXlsx(
      input: ImportUsersInput,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
    ): Promise<UserImportExecutionResult> {
      if (actor.deptId === null) {
        throw DomainError.forbidden("errors.importDepartmentRequired");
      }
      const scopedActor = { ...actor, deptId: actor.deptId };

      const { locale } = preferences;
      const rows = await parseImportWorkbook(input, locale);
      const context = await preloadImportContext(rows, locale);
      const { validatedUsers, allErrors, rowErrorsMap } = await validateImportRows(
        rows,
        context,
        scopedActor,
        locale,
      );

      // Atomic validation gate: if ANY row failed, write ZERO users and emit downloadable .xlsx report
      if (allErrors.length > 0) {
        return emitImportValidationFailure(
          input,
          rows,
          allErrors,
          rowErrorsMap,
          scopedActor,
          preferences,
        );
      }

      return persistValidatedImportUsers(validatedUsers, input, rows.length, scopedActor);
    },

    async createErrorReportDownloadUrl(
      fileId: number,
      actor: AuthzSnapshot,
    ): Promise<FileDownloadUrlResponseDto> {
      return fileStorage.createControlledDownloadUrl(fileId, actor, {
        expectedBizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
        notFoundMessageKey: "errors.importReportNotFound",
      });
    },
  };
}

export type UserImportService = ReturnType<typeof createUserImportService>;
