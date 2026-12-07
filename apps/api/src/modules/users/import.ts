import { randomUUID } from "node:crypto";

import { hashPassword } from "@workspace/auth/server";
import {
  assertDataScopeWithinActorScope,
  assertPermissionsWithinActorScope,
  createEncryptedSearchableField,
  type Database,
  type FieldCryptoKeyRing,
  isDeptInDataScope,
  schema,
} from "@workspace/db";
import {
  type AuthzSnapshot,
  DATA_SCOPES,
  DICT_CODES,
  FILE_BIZ_TYPES,
  isValidPhoneNumber,
  maskPhone,
  normalizePhoneNumber,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { type AuthzService, loadRoleBindingsByRoleId } from "../authz/service";
import {
  buildExcelImportTemplateBuffer,
  createImportErrorReportStream,
  ExcelImportError,
  type ExcelImportColumnSpec,
  type FailedImportRowRecord,
  loadExcelDictTranslatorFromDb,
  type ParsedExcelRow,
  readExcelRowsStream,
  validateXlsxUploadBuffer,
  XLSX_MIME_TYPE,
} from "../excel";
import { createFileStorageService, type ObjectStorageClient } from "../storage";
import type { FileDownloadUrlResponseDto } from "../storage/schema";

export const USER_IMPORT_SHEET_NAME = "用户导入数据" as const;
export const USER_IMPORT_TEMPLATE_FILE_NAME = "用户导入模板.xlsx" as const;
export const USER_IMPORT_DICT_CODES = [DICT_CODES.USER_STATUS] as const;

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INLINE_ERRORS = 200;
const PASSWORD_HASH_CONCURRENCY = 16;
const USER_INSERT_CHUNK_SIZE = 200;
const ROLE_INSERT_CHUNK_SIZE = 500;

export const USER_IMPORT_COLUMNS: readonly ExcelImportColumnSpec[] = [
  {
    key: "username",
    header: "用户名",
    required: true,
    width: 18,
    example: "zhangsan",
    description: "登录用户名（3-30 位字母、数字、下划线、点或连字符，全站唯一）",
  },
  {
    key: "name",
    header: "姓名",
    required: true,
    width: 16,
    example: "张三",
    description: "用户显示姓名（1-100 个字符）",
  },
  {
    key: "email",
    header: "邮箱",
    required: true,
    width: 28,
    example: "zhangsan@example.com",
    description: "电子邮箱地址（全站唯一）",
  },
  {
    key: "phone",
    header: "手机号",
    required: false,
    width: 18,
    example: "13800138000",
    description: "联系手机号（选填，7-20 位数字，支持国际区号 +，落库自动 AES-GCM 加密）",
    textFormat: true,
  },
  {
    key: "password",
    header: "初始密码",
    required: true,
    width: 18,
    example: "InitPass123!",
    description: "初始登录密码（8-128 位字符，落库自动哈希存储）",
    textFormat: true,
  },
  {
    key: "dept",
    header: "所属部门",
    required: true,
    width: 22,
    example: "总公司",
    description:
      "归属部门名称或部门 ID（须为您当前数据范围内存在的启用状态部门；同名部门请填写部门 ID）",
    textFormat: true,
  },
  {
    key: "roleCodes",
    header: "角色编码",
    required: false,
    width: 24,
    example: "",
    description: "分配的角色编码（选填，多个编码用英文逗号 , 或顿号 、 分隔；禁止越权授角）",
    textFormat: true,
  },
  {
    key: "status",
    header: "状态",
    required: false,
    width: 12,
    example: "正常",
    description: "账号状态（选填，默认「正常」，支持字典中文标签或编码）",
    dictCode: DICT_CODES.USER_STATUS,
  },
];

export const USER_IMPORT_REQUIRED_HEADERS: readonly string[] = USER_IMPORT_COLUMNS.filter(
  (col) => col.required,
).map((col) => col.header);

const HEADER_TO_FIELD_MAP = new Map<string, { key: string; header: string }>(
  USER_IMPORT_COLUMNS.map((col) => [col.key, { key: col.key, header: col.header }]),
);

export const userImportRowSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, "用户名至少 3 个字符")
    .max(30, "用户名最多 30 个字符")
    .regex(/^[a-zA-Z0-9_.-]+$/, "用户名仅允许字母、数字、下划线、点或连字符")
    .transform((v) => v.toLowerCase()),
  name: z.string().trim().min(1, "姓名不能为空").max(100, "姓名最多 100 个字符"),
  email: z
    .string()
    .trim()
    .pipe(z.email("请输入合法的邮箱地址"))
    .transform((v) => v.toLowerCase()),
  phone: z
    .string()
    .trim()
    .refine((value) => value === "" || isValidPhoneNumber(value), {
      message: "请输入合法的手机号（7-20 位数字，可选国际区号前缀 +）",
    })
    .transform((value) => (value === "" ? null : value)),
  password: z.string().min(8, "初始密码至少 8 位").max(128, "初始密码最多 128 位"),
  dept: z.string().trim().min(1, "所属部门不能为空"),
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

export interface UserImportRowError {
  readonly rowNumber: number;
  readonly field: string;
  readonly fieldLabel: string;
  readonly value: string;
  readonly message: string;
}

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
    username: row.cells["用户名"] ?? "",
    name: row.cells["姓名"] ?? "",
    email: row.cells["邮箱"] ?? "",
    phone: row.cells["手机号"] ?? "",
    password: row.cells["初始密码"] ?? "",
    dept: row.cells["所属部门"] ?? "",
    roleCodes: row.cells["角色编码"] ?? "",
    statusRaw: row.cells["状态"] ?? "",
  };
}

function buildErrorReportFileName(now: Date = new Date()): string {
  const shanghaiMs = now.getTime() + 8 * 60 * 60 * 1000;
  const shifted = new Date(shanghaiMs);
  const stamp = [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0"),
    "_",
    String(shifted.getUTCHours()).padStart(2, "0"),
    String(shifted.getUTCMinutes()).padStart(2, "0"),
    String(shifted.getUTCSeconds()).padStart(2, "0"),
  ].join("");
  return `用户导入错误报告_${stamp}.xlsx`;
}

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const pgError = error as { code?: unknown; cause?: { code?: unknown } };
  return pgError.code === "23505" || pgError.cause?.code === "23505";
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
  readonly objectStorage: ObjectStorageClient;
}

export function createUserImportService(deps: UserImportServiceDeps) {
  const { db, authzService, fieldCryptoKeyRing, objectStorage } = deps;
  const fileStorageService = createFileStorageService({ db, storage: objectStorage });
  const phoneField = createEncryptedSearchableField({
    keyRing: fieldCryptoKeyRing,
    blindIndexContext: "user.phone",
    normalize: normalizePhoneNumber,
    validate: isValidPhoneNumber,
    invalidMessage: "请输入合法的手机号",
    createValidationError: (message) => DomainError.badRequest(message),
    mask: maskPhone,
  });

  return {
    async generateTemplate(actor: AuthzSnapshot): Promise<Buffer> {
      const [dictTranslator, allDepts, allRoles] = await Promise.all([
        loadExcelDictTranslatorFromDb(db, USER_IMPORT_DICT_CODES),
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

      const defaultDeptName = scopedDepts[0]?.name || "总公司";
      const scopedDeptHints = scopedDepts.map((d) => `${d.name}（ID: ${d.id}）`);
      const columnsWithHints: ExcelImportColumnSpec[] = USER_IMPORT_COLUMNS.map((col) => {
        if (col.key === "dept") {
          return {
            ...col,
            example: defaultDeptName,
            extraHint:
              scopedDeptHints.length > 0
                ? `当前可选部门示例：${scopedDeptHints.join("；")}`
                : undefined,
          };
        }
        if (col.key === "roleCodes") {
          return {
            ...col,
            extraHint:
              visibleRoleExamples.length > 0
                ? `角色编码示例：${visibleRoleExamples.join("；")}`
                : undefined,
          };
        }
        return col;
      });

      return buildExcelImportTemplateBuffer({
        dataSheetName: USER_IMPORT_SHEET_NAME,
        columns: columnsWithHints,
        dictTranslator,
        extraNotes: [
          {
            title: "原子性说明",
            detail:
              "批量导入采用全量校验后事务落库策略：若文件中任意一行校验失败，整批零数据写入，系统将提供可下载的错误明细 .xlsx 报告。",
          },
          {
            title: "安全边界",
            detail:
              "导入时自动校验目标部门是否属于您的数据范围、所分配角色是否超出您的权限集；非超级管理员禁止分配 super_admin 角色。",
          },
        ],
      });
    },

    async importUsersFromXlsx(
      input: {
        readonly fileName: string;
        readonly mimeType: string;
        readonly buffer: Buffer;
        readonly maxRows?: number;
        readonly maxFileSizeBytes?: number;
      },
      actor: AuthzSnapshot,
    ): Promise<UserImportExecutionResult> {
      if (actor.deptId === null) {
        throw DomainError.forbidden("当前用户未绑定所属部门，无法执行批量导入");
      }

      let parsedWorkbook;
      try {
        validateXlsxUploadBuffer({
          fileName: input.fileName,
          mimeType: input.mimeType,
          buffer: input.buffer,
          maxSizeBytes: input.maxFileSizeBytes,
        });
        parsedWorkbook = await readExcelRowsStream({
          buffer: input.buffer,
          requiredHeaders: USER_IMPORT_REQUIRED_HEADERS,
          maxRows: input.maxRows,
        });
      } catch (error) {
        if (error instanceof ExcelImportError) {
          throw DomainError.badRequest(error.message);
        }
        throw error;
      }

      const rows = parsedWorkbook.rows;

      // Preload reference catalogs in parallel once for the entire batch
      const [dictTranslator, deptRows, roleRows] = await Promise.all([
        loadExcelDictTranslatorFromDb(db, USER_IMPORT_DICT_CODES),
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
      const deptsByName = new Map<string, (typeof deptRows)[number][]>();
      for (const d of deptRows) {
        const key = d.name.trim().toLowerCase();
        const list = deptsByName.get(key) ?? [];
        list.push(d);
        deptsByName.set(key, list);
      }
      const roleByCode = new Map(roleRows.map((r) => [r.code.trim().toLowerCase(), r]));
      const roleBindings = await loadRoleBindingsByRoleId(
        db,
        roleRows.map((r) => r.id),
      );

      // Collect normalized candidate usernames/emails for one batched DB duplicate lookup
      const candidateUsernames = new Set<string>();
      const candidateEmails = new Set<string>();
      for (const row of rows) {
        const raw = extractRowRawInput(row);
        if (raw.username.trim()) candidateUsernames.add(raw.username.trim().toLowerCase());
        if (raw.email.trim()) candidateEmails.add(raw.email.trim().toLowerCase());
      }

      const [existingUsernameRows, existingEmailRows] = await Promise.all([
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

      const seenUsernameRow = new Map<string, number>();
      const seenEmailRow = new Map<string, number>();
      const deptScopeCache = new Map<number, boolean>();

      const allErrors: UserImportRowError[] = [];
      const rowErrorsMap = new Map<number, string[]>();

      const pushError = (
        rowNumber: number,
        field: string,
        value: string,
        message: string,
      ): void => {
        const fieldMeta = HEADER_TO_FIELD_MAP.get(field) ?? { key: field, header: field };
        const safeValue = field === "password" ? (value ? "******" : "") : value.slice(0, 120);
        allErrors.push({
          rowNumber,
          field: fieldMeta.key,
          fieldLabel: fieldMeta.header,
          value: safeValue,
          message,
        });
        const list = rowErrorsMap.get(rowNumber) ?? [];
        list.push(`[${fieldMeta.header}] ${message}`);
        rowErrorsMap.set(rowNumber, list);
      };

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

      const validatedUsers: ValidatedImportUser[] = [];

      for (const row of rows) {
        const raw = extractRowRawInput(row);
        const parsed = userImportRowSchema.safeParse(raw);
        let rowHasError = false;

        if (!parsed.success) {
          rowHasError = true;
          for (const issue of parsed.error.issues) {
            const key = String(issue.path[0] ?? "row");
            const rawVal = key in raw ? String(raw[key as keyof typeof raw] ?? "") : "";
            pushError(row.rowNumber, key, rawVal, issue.message);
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
                ? `可选值：${dictLookup.allowedLabels.join(" / ")}`
                : "字典未配置可用项";
            pushError(
              row.rowNumber,
              "status",
              raw.statusRaw,
              `无效的用户状态「${raw.statusRaw}」（${allowedText}）`,
            );
          } else if (dictLookup.value === "disabled") {
            banned = true;
          } else if (dictLookup.value !== "active") {
            rowHasError = true;
            pushError(
              row.rowNumber,
              "status",
              raw.statusRaw,
              `不支持的用户状态编码「${dictLookup.value}」`,
            );
          }
        }

        if (!parsed.success) {
          // Also check obvious username/email/dept/role issues when non-empty for complete feedback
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
            `用户名与第 ${firstUsernameRow} 行重复`,
          );
        } else {
          seenUsernameRow.set(data.username, row.rowNumber);
          if (existingUsernames.has(data.username)) {
            rowHasError = true;
            pushError(row.rowNumber, "username", data.username, `用户名「${data.username}」已存在`);
          }
        }

        const firstEmailRow = seenEmailRow.get(data.email);
        if (firstEmailRow !== undefined) {
          rowHasError = true;
          pushError(row.rowNumber, "email", data.email, `邮箱与第 ${firstEmailRow} 行重复`);
        } else {
          seenEmailRow.set(data.email, row.rowNumber);
          if (existingEmails.has(data.email)) {
            rowHasError = true;
            pushError(row.rowNumber, "email", data.email, `邮箱「${data.email}」已存在`);
          }
        }

        // Department resolution (by numeric ID or unique name) & Data Scope guard
        const trimmedDeptInput = data.dept.trim();
        let dept: (typeof deptRows)[number] | undefined;
        let deptAmbiguous = false;

        if (/^\d+$/.test(trimmedDeptInput)) {
          dept = deptById.get(Number(trimmedDeptInput));
        }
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
            `部门名称「${data.dept}」存在多个同名部门，请改用具体部门 ID`,
          );
        } else if (!dept) {
          rowHasError = true;
          pushError(row.rowNumber, "dept", data.dept, `部门「${data.dept}」不存在`);
        } else if (dept.status === "disabled") {
          rowHasError = true;
          pushError(
            row.rowNumber,
            "dept",
            data.dept,
            `部门「${dept.name}（ID: ${dept.id}）」已停用，无法分配用户`,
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
              `目标部门「${dept.name}（ID: ${dept.id}）」超出您的数据范围`,
            );
          }
        }

        // Role resolution & anti-privilege-escalation guard
        const resolvedRoleIds: number[] = [];
        for (const roleCode of data.roleCodes) {
          const role = roleByCode.get(roleCode.toLowerCase());
          if (!role) {
            rowHasError = true;
            pushError(row.rowNumber, "roleCodes", roleCode, `角色编码「${roleCode}」不存在`);
            continue;
          }

          if (!actor.isSuperAdmin) {
            if (role.code === SUPER_ADMIN_ROLE_CODE) {
              rowHasError = true;
              pushError(
                row.rowNumber,
                "roleCodes",
                roleCode,
                "非超级管理员不能分配 super_admin 角色",
              );
              continue;
            }

            const detail = roleBindings.get(role.id);
            const rolePerms = detail?.permissionCodes ?? [];
            const roleCustomDepts =
              role.dataScope === DATA_SCOPES.CUSTOM ? (detail?.customDeptIds ?? []) : [];

            try {
              assertPermissionsWithinActorScope(actor, rolePerms);
              if (dept) {
                await assertDataScopeWithinActorScope(db, actor, role.dataScope, roleCustomDepts, {
                  targetDeptId: dept.id,
                  targetDeptPath: dept.path,
                  targetUserId: "__new__",
                });
              }
            } catch (err) {
              rowHasError = true;
              const reason = err instanceof Error ? err.message : "角色超出当前操作者可授予范围";
              pushError(
                row.rowNumber,
                "roleCodes",
                roleCode,
                `角色「${role.name}」越权：${reason}`,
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

      // Atomic validation gate: if ANY row failed, write ZERO users and emit downloadable .xlsx report
      if (allErrors.length > 0) {
        const failedRows: FailedImportRowRecord[] = [];
        for (const row of rows) {
          const reasons = rowErrorsMap.get(row.rowNumber);
          if (reasons && reasons.length > 0) {
            failedRows.push({
              rowNumber: row.rowNumber,
              cells: row.cells,
              errorSummary: reasons.join("；"),
            });
          }
        }

        let errorReportFileId: number | null = null;
        let errorReportFileName: string | null = null;

        if (objectStorage.bucket) {
          const reportFileName = buildErrorReportFileName();
          const { stream, completion } = createImportErrorReportStream({
            columns: USER_IMPORT_COLUMNS.map((col) => ({
              key: col.key,
              header: col.header,
              width: col.width,
              sanitizeValue: col.key === "password" ? (v) => (v ? "******" : "") : undefined,
            })),
            failedRows,
          });

          const [managedFile] = await Promise.all([
            fileStorageService.createManagedFileFromStream({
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

      // All rows passed: prepare password hashes and encrypted phones outside DB transaction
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
        if (isPgUniqueViolation(error)) {
          throw DomainError.conflict("导入期间检测到并发用户名或邮箱冲突，事务已整体回滚，请重试");
        }
        throw error;
      }

      // Audit Log records only safe summary (never plaintext passwords or unmasked phones)
      recordAuditDiff({
        before: null,
        after: {
          status: "succeeded",
          fileName: input.fileName,
          totalRows: rows.length,
          importedCount: preparedUsers.length,
          usernamesSample: validatedUsers.slice(0, 20).map((u) => u.username),
        },
      });

      return {
        ok: true,
        totalRows: rows.length,
        importedCount: preparedUsers.length,
      };
    },

    async createErrorReportDownloadUrl(
      fileId: number,
      actor: AuthzSnapshot,
    ): Promise<FileDownloadUrlResponseDto> {
      const [fileRow] = await db
        .select({
          id: schema.sysFiles.id,
          bizType: schema.sysFiles.bizType,
        })
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, fileId))
        .limit(1);

      if (!fileRow || fileRow.bizType !== FILE_BIZ_TYPES.IMPORT_ERROR_REPORT) {
        throw DomainError.notFound("导入错误报告不存在");
      }

      return fileStorageService.createControlledDownloadUrl(fileId, actor);
    },
  };
}

export type UserImportService = ReturnType<typeof createUserImportService>;
