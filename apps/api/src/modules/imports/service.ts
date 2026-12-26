import type { Readable } from "node:stream";

import { type Database, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  type AuthzSnapshot,
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  ERROR_CODES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  IMPORT_JOB_STATUSES,
  type ImportConflictPolicy,
  type ImportJobAccepted,
  type ImportJobStatusDto,
  type ImportRowError,
  type ImportSuccess,
  type ImportValidationFailure,
  type PermissionCode,
  sanitizeFileName,
  validateXlsxFileMeta,
} from "@tenson/shared";
import { type Locale, type RegionalPreferences, SUPPORTED_LOCALES } from "@tenson/shared/i18n";
import { and, eq, desc, gt, or, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import { logger } from "../../lib/infra/observability";
import type { ApiRuntime } from "../../lib/runtime/api";
import { recordAuditDiff } from "../../middlewares/audit";
import type { AuthzService, DatabaseTransaction } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import {
  buildExcelImportTemplateBuffer,
  buildTimestampedExcelFileName,
  createImportErrorReportStream,
  createXlsxMagicGuardStream,
  type ExcelDictTranslator,
  type ExcelImportColumnSpec,
  ExcelImportError,
  type FailedImportRowRecord,
  loadExcelDictTranslatorFromDb,
  normalizeExcelHeader,
  type ParsedExcelRow,
  readExcelRowsStream,
  validateXlsxUploadBuffer,
  XLSX_MIME_TYPE,
} from "../excel";
import type { SettingsReader } from "../settings/reader";
import { type FileStorageService, ManagedFileUploadError } from "../storage";
import {
  createImportMatcher,
  type ImportTarget,
  type MatchedImportRow,
  prepareImportUpdate,
  verifyImportMatches,
} from "./matching";
import type { StreamedImportFile } from "./multipart";

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const SOURCE_FILE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INLINE_ERRORS = 200;

export interface ImportRuntime {
  readonly db: Database;
  readonly authzService: AuthzService;
  readonly fileStorage: FileStorageService;
  readonly settings: SettingsReader;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly eventHub: RealtimeEventHub;
}

type Guidance = Pick<ExcelImportColumnSpec, "example" | "description" | "extraHint">;
export interface ImportColumn<Key extends string> extends Omit<
  ExcelImportColumnSpec,
  keyof Guidance
> {
  readonly key: Key;
  readonly sanitizeValue?: (value: string) => string;
  readonly unique?: {
    normalize: (value: string) => string;
    repeated: (rowNumber: number) => string;
  };
}

interface RequestContext {
  readonly runtime: ImportRuntime;
  readonly actor: AuthzSnapshot;
  readonly locale: Locale;
}

export interface ImportBatch extends RequestContext {
  readonly actor: AuthzSnapshot & { readonly deptId: number };
  readonly policy: ImportConflictPolicy;
  readonly dictionaries: ExcelDictTranslator;
}

type Report = (field: string, message: string) => void;

type ValidateRow<Input> = (
  row: ParsedExcelRow,
  report: Report,
) => Promise<Input | undefined> | Input | undefined;

interface ImportSource<Key extends string> {
  readonly rows: readonly ParsedExcelRow[];
  readonly candidates: (key: Key) => string[];
}

interface Matching<Key extends string, Target extends ImportTarget<Key>> {
  readonly keys: readonly [Key, ...Key[]];
  load(context: ImportBatch, source: ImportSource<Key>): Promise<readonly Target[]>;
}

interface Update<Key extends string, Target extends ImportTarget<Key>> {
  readonly permission: PermissionCode;
  readonly fields: readonly Key[];
  validate(
    context: ImportBatch,
    cells: Partial<Record<Key, string>>,
    report: Report,
  ): Partial<Pick<Target, Key>> | undefined;
}

interface ImportPlan<Key extends string, Input, Target extends ImportTarget<Key>> {
  readonly authorize: (tx: DatabaseTransaction) => Promise<AuthzSnapshot>;
  readonly verifyMatches: (locked: readonly Target[]) => void;
  readonly creates: readonly Input[];
  readonly matches: readonly MatchedImportRow<Key, Target>[];
}

// Only definitions with a declared identity may skip. Updating additionally needs a Permission
// and an explicit list of editable fields, even when the uploaded file contains only new rows.
type ConflictRules<Key extends string, Target extends ImportTarget<Key>> =
  | { policies: readonly ["error"]; matching?: never }
  | { policies: readonly ["error", "skip"]; matching: Matching<Key, Target> & { update?: never } }
  | {
      policies: readonly ["error", "update"] | readonly ["error", "skip", "update"];
      matching: Matching<Key, Target> & { update: Update<Key, Target> };
    };

export type ImportDefinition<
  Key extends string,
  Input,
  Target extends ImportTarget<Key> = never,
> = ConflictRules<Key, Target> & {
  readonly module: string;
  readonly tag: string;
  readonly path: string;
  readonly permission: PermissionCode;
  columns(locale: Locale): readonly ImportColumn<Key>[];
  template(context: RequestContext & { policies: readonly ImportConflictPolicy[] }): Promise<{
    fileName: string;
    dataSheetName: string;
    guidance: Record<Key, Guidance>;
    extraNotes: readonly { title: string; detail: string }[];
  }>;
  reportName(locale: Locale): string;
  preload(context: ImportBatch, source: ImportSource<Key>): Promise<ValidateRow<Input>>;
  commit(
    context: ImportBatch,
    plan: ImportPlan<Key, Input, Target>,
    result: ImportSuccess,
  ): Promise<void>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyImportDefinition = ImportDefinition<any, any, any>;

async function readWorkbook(
  file: File,
  columns: readonly ImportColumn<string>[],
  requiredHeaders: readonly string[],
  aliases: ReadonlyMap<string, string>,
  locale: Locale,
) {
  const buffer = Buffer.from(await file.arrayBuffer());
  try {
    validateXlsxUploadBuffer({ fileName: file.name, mimeType: file.type, buffer });
    const workbook = await readExcelRowsStream({
      buffer,
      requiredHeaders,
      headerAliases: aliases,
      headerLabels: new Map(columns.map(({ key, header }) => [key, header])),
      locale,
    });
    return workbook.rows;
  } catch (error) {
    if (error instanceof ExcelImportError)
      throw DomainError.badRequest(error.messageKey, error.messageParams);
    throw error;
  }
}

async function validateBatch<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
  batch: ImportBatch,
  columns: readonly ImportColumn<Key>[],
  rows: readonly ParsedExcelRow[],
) {
  const { matching } = definition;
  const t = createApiTranslator(batch.locale);
  const fields = new Map<string, ImportColumn<Key>>(columns.map((column) => [column.key, column]));
  const source: ImportSource<Key> = {
    rows,
    candidates(key) {
      const unique = fields.get(key)?.unique;
      if (!unique) return [];
      return [
        ...new Set(rows.map(({ cells }) => unique.normalize(cells[key] ?? "")).filter(Boolean)),
      ];
    },
  };
  const validate = await definition.preload(batch, source);
  const match = matching
    ? createImportMatcher(columns, matching.keys, await matching.load(batch, source))
    : undefined;
  const uniqueColumns = columns.flatMap(({ key, unique }) =>
    unique ? [{ key, unique, seen: new Map<string, number>() }] : [],
  );
  const errors: ImportRowError[] = [];
  const creates: Input[] = [];
  const matches: MatchedImportRow<Key, Target>[] = [];
  for (const row of rows) {
    const { rowNumber, cells } = row;
    const report = (field: string, message: string) => {
      const column = fields.get(field);
      const value = cells[field] ?? "";
      errors.push({
        rowNumber,
        field,
        fieldLabel: column?.header ?? field,
        message,
        value: column?.sanitizeValue ? column.sanitizeValue(value) : value.slice(0, 120),
      });
    };
    // A bad ordinary field must not hide a duplicate key on this or a later row.
    for (const { key, unique, seen } of uniqueColumns) {
      const value = unique.normalize(cells[key] ?? "");
      if (!value) continue;
      const first = seen.get(value);
      if (first !== undefined) report(key, unique.repeated(first));
      else seen.set(value, rowNumber);
    }
    const hit = match?.(cells);
    if (!hit || hit.kind === "create") {
      const input = await validate(row, report);
      if (input !== undefined) creates.push(input);
    } else if (hit.kind !== "matched") {
      report(hit.key, t(hit.kind === "missing" ? "excel.matchRequired" : "excel.uniqueConflict"));
    } else if (batch.policy === "error") {
      report(matching!.keys[0], t("excel.uniqueConflict"));
    } else if (batch.policy === "skip") {
      matches.push({ kind: "skip", target: hit.target, unique: hit.unique, values: {} });
    } else {
      const update = matching!.update!;
      const prepared = prepareImportUpdate(hit.target, update.fields, cells, (values) =>
        update.validate(batch, values, report),
      );
      if (prepared) matches.push({ ...prepared, unique: hit.unique });
    }
  }
  return { creates, matches, errors };
}

async function validationFailure(
  batch: ImportBatch,
  module: string,
  columns: readonly ImportColumn<string>[],
  rows: readonly ParsedExcelRow[],
  errors: ImportRowError[],
  preferences: RegionalPreferences,
  reportName: string,
): Promise<ImportValidationFailure> {
  const {
    actor,
    runtime: { fileStorage },
    locale,
  } = batch;
  const byRow = Map.groupBy(errors, ({ rowNumber }) => rowNumber);
  const failedRows: FailedImportRowRecord[] = [];
  for (const { rowNumber, cells } of rows) {
    const issues = byRow.get(rowNumber);
    if (issues) {
      const reasons = issues.map(({ fieldLabel, message }) => `[${fieldLabel}] ${message}`);
      failedRows.push({
        rowNumber,
        cells,
        errorSummary: reasons.join(locale === "en-US" ? "; " : "；"),
      });
    }
  }

  let errorReportFileId: number | null = null;
  let errorReportFileName: string | null = null;
  let errorReportUploadFailed = false;
  if (fileStorage.isConfigured) {
    const { stream, completion } = createImportErrorReportStream({
      columns,
      failedRows,
      preferences,
    });
    try {
      const [managedFile] = await Promise.all([
        fileStorage.createManagedFileFromStream({
          originalName: buildTimestampedExcelFileName(reportName, preferences.timezone),
          mimeType: XLSX_MIME_TYPE,
          extension: ".xlsx",
          bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
          importModule: module,
          deptId: actor.deptId,
          createdBy: actor.userId,
          expiresAt: new Date(Date.now() + ERROR_REPORT_TTL_MS),
          body: stream,
        }),
        completion,
      ]);
      errorReportFileId = managedFile.id;
      errorReportFileName = managedFile.originalName;
    } catch (error) {
      stream.destroy();
      if (!(error instanceof ManagedFileUploadError)) throw error;
      errorReportUploadFailed = true;
      // Storage diagnostics can include request data. Keep only safe, actionable context.
      logger.warn(
        { scope: "imports:report", module, failedRowCount: failedRows.length },
        "Failed to upload import error report",
      );
    }
  }

  const counts = {
    totalRows: rows.length,
    failedRowCount: failedRows.length,
    errorCount: errors.length,
    importedCount: 0 as const,
  };
  recordAuditDiff({
    before: null,
    after: {
      module,
      policy: batch.policy,
      status: "validation_failed",
      ...counts,
      errorReportFileId,
      errorReportUploadFailed,
    },
  });

  return {
    code: "IMPORT_VALIDATION_FAILED",
    message: createApiTranslator(locale)("excel.importValidationSummary", counts),
    ...counts,
    errors: errors.slice(0, MAX_INLINE_ERRORS),
    errorsTruncated: errors.length > MAX_INLINE_ERRORS,
    errorReportFileId,
    errorReportFileName,
    errorReportUploadFailed,
  };
}

export function createImportService<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
  runtime: ApiRuntime,
) {
  const { matching } = definition;
  if (matching?.update?.fields.some((field) => matching.keys.includes(field))) {
    throw new Error("Import match keys cannot be editable");
  }
  const availablePolicies = (actor: AuthzSnapshot) =>
    definition.policies.filter(
      (policy) =>
        policy !== "update" ||
        hasPermissions(actor.permissions, actor.isSuperAdmin, matching!.update!.permission),
    );
  const aliases = new Map<string, string>();
  for (const locale of SUPPORTED_LOCALES) {
    for (const { key, header } of definition.columns(locale)) {
      aliases.set(normalizeExcelHeader(key).toLowerCase(), key);
      aliases.set(normalizeExcelHeader(header).toLowerCase(), key);
    }
  }

  const loadDictionaries = (columns: readonly ImportColumn<Key>[], locale: Locale) =>
    loadExcelDictTranslatorFromDb(
      runtime.db,
      columns.flatMap(({ dictCode }) => (dictCode ? [dictCode] : [])),
      locale,
    );

  return {
    async generateTemplate(actor: AuthzSnapshot, locale: Locale) {
      const columns = definition.columns(locale);
      const [{ fileName, dataSheetName, guidance, extraNotes }, dictTranslator] = await Promise.all(
        [
          definition.template({ runtime, actor, locale, policies: availablePolicies(actor) }),
          loadDictionaries(columns, locale),
        ],
      );
      const buffer = await buildExcelImportTemplateBuffer({
        dataSheetName,
        columns: columns.map((column) => ({ ...column, ...guidance[column.key] })),
        dictTranslator,
        extraNotes,
        locale,
      });
      return { buffer, fileName: fileName + ".xlsx" };
    },

    async submit(
      file: File,
      policy: ImportConflictPolicy,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
    ): Promise<ImportSuccess | ImportValidationFailure> {
      if (!availablePolicies(actor).includes(policy))
        throw DomainError.forbidden("errors.forbidden");
      if (actor.deptId === null) throw DomainError.forbidden("errors.importDepartmentRequired");
      const { locale } = preferences;
      const columns = definition.columns(locale);
      const required = new Set<string>(matching?.keys);
      if (policy === "error") {
        for (const column of columns) if (column.required) required.add(column.key);
      }
      const rows = await readWorkbook(file, columns, [...required], aliases, locale);
      const batch = {
        runtime,
        actor: { ...actor, deptId: actor.deptId },
        locale,
        policy,
        dictionaries: await loadDictionaries(columns, locale),
      };
      const { errors, creates, matches } = await validateBatch(definition, batch, columns, rows);
      if (errors.length > 0) {
        return validationFailure(
          batch,
          definition.module,
          columns,
          rows,
          errors,
          preferences,
          definition.reportName(locale),
        );
      }
      if (creates.length + matches.length !== rows.length)
        throw new Error("An import row has neither a validated input nor an error");
      const updatedCount = matches.filter(({ kind }) => kind === "update").length;
      const result = {
        totalRows: rows.length,
        createdCount: creates.length,
        updatedCount,
        skippedCount: matches.length - updatedCount,
        importedCount: creates.length + updatedCount,
      };
      recordAuditDiff({ meta: { module: definition.module, policy, totalRows: rows.length } });
      const authorize = async (tx: DatabaseTransaction) => {
        const current = await runtime.authzService.getLockedSnapshot(tx, actor.userId);
        if (
          !current ||
          current.deptId !== actor.deptId ||
          !hasPermissions(current.permissions, current.isSuperAdmin, definition.permission) ||
          !availablePolicies(current).includes(policy)
        )
          throw DomainError.conflict("errors.importConflict");
        return current;
      };
      const verifyMatches = (locked: readonly Target[]) => {
        if (matching) verifyImportMatches(columns, matching.keys, matches, locked);
      };
      await definition.commit(batch, { creates, matches, authorize, verifyMatches }, result);
      return result;
    },

    shouldUseAsync(fileSize: number, mode: "auto" | "sync" | "async"): boolean {
      if (mode === "async") return true;
      if (mode === "sync") return false;
      return (
        runtime.fileStorage.isConfigured &&
        fileSize >= runtime.importsModule.asyncImportThresholdBytes
      );
    },

    asyncImportThresholdBytes: runtime.importsModule.asyncImportThresholdBytes,

    async submitAsync(
      file: Pick<StreamedImportFile, "name" | "type" | "size" | "openStream">,
      policy: ImportConflictPolicy,
      actor: AuthzSnapshot,
      preferences: RegionalPreferences,
    ): Promise<ImportJobAccepted> {
      if (!availablePolicies(actor).includes(policy)) {
        throw DomainError.forbidden("errors.forbidden");
      }
      if (actor.deptId === null) {
        throw DomainError.forbidden("errors.importDepartmentRequired");
      }
      if (!runtime.fileStorage.isConfigured) {
        throw new DomainError(
          503,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          "errors.importStorageUnavailable",
        );
      }

      const metaCheck = validateXlsxFileMeta({
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        maxSizeBytes: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
      });
      if (!metaCheck.ok) {
        throw DomainError.badRequest(metaCheck.messageKey, metaCheck.messageParams);
      }

      // Stream directly from the multipart file stream into Object Storage while verifying the
      // 4-byte ZIP header and size limit — never buffering the workbook in HTTP memory.
      const guard = createXlsxMagicGuardStream(DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES);
      const sourceStream: Readable = file.openStream();
      sourceStream.pipe(guard);
      sourceStream.on("error", (err) => guard.destroy(err));

      let sourceFileId: number;
      try {
        const managedFile = await runtime.fileStorage.createManagedFileFromStream({
          originalName: sanitizeFileName(file.name) || "import.xlsx",
          mimeType: XLSX_MIME_TYPE,
          extension: ".xlsx",
          bizType: FILE_BIZ_TYPES.IMPORT_SOURCE,
          importModule: definition.module,
          deptId: actor.deptId,
          createdBy: actor.userId,
          expiresAt: new Date(Date.now() + SOURCE_FILE_TTL_MS),
          body: guard,
        });
        sourceFileId = managedFile.id;
      } catch (error) {
        sourceStream.destroy();
        guard.destroy();
        if (error instanceof ExcelImportError) {
          throw DomainError.badRequest(error.messageKey, error.messageParams);
        }
        throw error;
      }

      const fileName = sanitizeFileName(file.name) || "import.xlsx";
      const [created] = await runtime.db
        .insert(schema.sysImportJobs)
        .values({
          module: definition.module,
          fileName,
          policy,
          preferences,
          status: IMPORT_JOB_STATUSES.PENDING,
          sourceFileId,
          deptId: actor.deptId,
          createdBy: actor.userId,
        })
        .returning({ id: schema.sysImportJobs.id });

      const jobId = created!.id;
      try {
        await runtime.importsModule.queue.enqueue({
          importJobId: jobId,
          module: definition.module,
        });
      } catch (error) {
        await runtime.db
          .update(schema.sysImportJobs)
          .set({
            status: IMPORT_JOB_STATUSES.FAILED,
            errorCode: "QUEUE_UNAVAILABLE",
            errorMessage: createApiTranslator(preferences.locale)("errors.internal"),
            finishedAt: new Date(),
          })
          .where(eq(schema.sysImportJobs.id, jobId))
          .catch(() => undefined);
        await runtime.db
          .update(schema.sysFiles)
          .set({ status: FILE_STATUSES.PENDING_CLEANUP })
          .where(eq(schema.sysFiles.id, sourceFileId))
          .catch(() => undefined);
        throw error;
      }

      recordAuditDiff({
        meta: { module: definition.module, policy, mode: "async", jobId },
      });

      return {
        jobId,
        module: definition.module,
        status: IMPORT_JOB_STATUSES.PENDING,
        fileName,
        policy,
      };
    },

    async history(actor: AuthzSnapshot, { page, pageSize }: { page: number; pageSize: number }) {
      const { sysImportJobs: jobs, sysFiles: files } = schema;
      const owned = and(eq(jobs.module, definition.module), eq(jobs.createdBy, actor.userId));
      // Expired reports must not turn an otherwise valid historical result into a broken link.
      const [rows, total] = await Promise.all([
        runtime.db
          .select({
            jobId: jobs.id,
            fileName: jobs.fileName,
            status: jobs.status,
            createdAt: jobs.createdAt,
            totalRows: jobs.totalRows,
            processedRows: jobs.processedRows,
            errorMessage: jobs.errorMessage,
            failedRowCount: jobs.failedRowCount,
            errorCount: jobs.errorCount,
            createdCount: jobs.createdCount,
            updatedCount: jobs.updatedCount,
            skippedCount: jobs.skippedCount,
            errorReportFileId: files.id,
            errorReportUploadFailed: jobs.errorReportUploadFailed,
          })
          .from(jobs)
          .leftJoin(
            files,
            and(
              eq(files.id, jobs.errorReportFileId),
              eq(files.status, FILE_STATUSES.READY),
              or(isNull(files.expiresAt), gt(files.expiresAt, sql`clock_timestamp()`)),
            ),
          )
          .where(owned)
          .orderBy(desc(jobs.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        runtime.db.$count(jobs, owned),
      ]);
      return {
        items: rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
        total,
        page,
        pageSize,
      };
    },

    async getImportJob(jobId: number, actor: AuthzSnapshot): Promise<ImportJobStatusDto> {
      const [row] = await runtime.db
        .select({
          job: schema.sysImportJobs,
          reportFileName: schema.sysFiles.originalName,
        })
        .from(schema.sysImportJobs)
        .leftJoin(schema.sysFiles, eq(schema.sysFiles.id, schema.sysImportJobs.errorReportFileId))
        .where(
          and(
            eq(schema.sysImportJobs.id, jobId),
            eq(schema.sysImportJobs.module, definition.module),
          ),
        )
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.importJobNotFound");
      }
      if (row.job.createdBy !== actor.userId) {
        throw DomainError.forbidden("errors.importJobOwnerOnly");
      }

      return {
        jobId: row.job.id,
        module: row.job.module,
        fileName: row.job.fileName,
        policy: row.job.policy,
        status: row.job.status,
        phase: row.job.phase ?? null,
        totalRows: row.job.totalRows,
        processedRows: row.job.processedRows,
        importedCount: row.job.createdCount + row.job.updatedCount,
        createdCount: row.job.createdCount,
        updatedCount: row.job.updatedCount,
        skippedCount: row.job.skippedCount,
        failedRowCount: row.job.failedRowCount,
        errorCount: row.job.errorCount,
        errors: row.job.inlineErrors ?? [],
        errorsTruncated: row.job.errorsTruncated,
        errorReportFileId: row.job.errorReportFileId,
        errorReportFileName: row.reportFileName ?? null,
        errorReportUploadFailed: row.job.errorReportUploadFailed,
        errorCode: row.job.errorCode,
        errorMessage: row.job.errorMessage,
        createdAt: row.job.createdAt.toISOString(),
        finishedAt: row.job.finishedAt ? row.job.finishedAt.toISOString() : null,
      };
    },

    createErrorReportDownloadUrl(fileId: number, actor: AuthzSnapshot) {
      recordAuditDiff({ meta: { module: definition.module, fileId } });
      return runtime.fileStorage.createControlledDownloadUrl(fileId, actor, {
        expectedBizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
        expectedImportModule: definition.module,
        notFoundMessageKey: "errors.importReportNotFound",
        skipAudit: true,
      });
    },
  };
}
