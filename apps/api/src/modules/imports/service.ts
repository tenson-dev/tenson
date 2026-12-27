import type { Readable } from "node:stream";

import { type Database, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  type AuthzSnapshot,
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  ERROR_CODES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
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
import { type Locale, type RegionalPreferences } from "@tenson/shared/i18n";
import { and, eq, desc, gt, or, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import type { ApiRuntime } from "../../lib/runtime/api";
import { recordAuditDiff } from "../../middlewares/audit";
import type { AuthzService, DatabaseTransaction } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import {
  buildExcelImportTemplateBuffer,
  createXlsxMagicGuardStream,
  type ExcelDictTranslator,
  type ExcelImportColumnSpec,
  ExcelImportError,
  type FailedImportRowRecord,
  loadExcelDictTranslatorFromDb,
  type ParsedExcelRow,
  readExcelRowsStream,
  validateXlsxUploadBuffer,
  XLSX_MIME_TYPE,
} from "../excel";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService } from "../storage";
import {
  availablePolicies,
  buildHeaderAliases,
  createImportValidator,
  MAX_INLINE_ERRORS,
  requiredImportHeaders,
  uploadImportErrorReport,
} from "./engine";
import type { ImportTarget, MatchedImportRow } from "./matching";
import type { StreamedImportFile } from "./multipart";

const SOURCE_FILE_TTL_MS = 24 * 60 * 60 * 1000;

export interface ImportRuntime {
  readonly db: Database | DatabaseTransaction;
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

// oxlint-disable-next-line typescript/no-explicit-any -- The registry holds definitions with distinct row, input and target types.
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

async function validationFailure(
  batch: ImportBatch,
  definition: AnyImportDefinition,
  columns: readonly ImportColumn<string>[],
  totalRows: number,
  errors: ImportRowError[],
  failedRows: FailedImportRowRecord[],
  preferences: RegionalPreferences,
): Promise<ImportValidationFailure> {
  const { module } = definition;
  const { locale } = batch;
  const {
    fileId: errorReportFileId,
    fileName: errorReportFileName,
    uploadFailed: errorReportUploadFailed,
  } = batch.runtime.fileStorage.isConfigured
    ? await uploadImportErrorReport(definition, batch, columns, preferences, [failedRows])
    : { fileId: null, fileName: null, uploadFailed: false };

  const counts = {
    totalRows,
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
  const aliases = buildHeaderAliases(definition);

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
          definition.template({
            runtime,
            actor,
            locale,
            policies: availablePolicies(definition, actor),
          }),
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
      if (!availablePolicies(definition, actor).includes(policy))
        throw DomainError.forbidden("errors.forbidden");
      if (actor.deptId === null) throw DomainError.forbidden("errors.importDepartmentRequired");
      const { locale } = preferences;
      const columns = definition.columns(locale);
      const required = requiredImportHeaders(definition, columns, policy);
      const rows = await readWorkbook(file, columns, required, aliases, locale);
      const batch = {
        runtime,
        actor: { ...actor, deptId: actor.deptId },
        locale,
        policy,
        dictionaries: await loadDictionaries(columns, locale),
      };
      const validate = createImportValidator(definition, columns);
      const { errors, failedRows, plan, result } = await validate(batch, rows);
      if (errors.length > 0) {
        return validationFailure(
          batch,
          definition,
          columns,
          rows.length,
          errors,
          failedRows,
          preferences,
        );
      }
      if (plan.creates.length + plan.matches.length !== rows.length)
        throw new Error("An import row has neither a validated input nor an error");
      recordAuditDiff({ meta: { module: definition.module, policy, totalRows: rows.length } });
      await definition.commit(batch, plan, result);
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
      if (!availablePolicies(definition, actor).includes(policy)) {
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
