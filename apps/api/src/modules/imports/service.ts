import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  type ImportConflictPolicy,
  type ImportRowError,
  type ImportSuccess,
  type ImportValidationFailure,
  type PermissionCode,
} from "@workspace/shared";
import { type Locale, type RegionalPreferences, SUPPORTED_LOCALES } from "@workspace/shared/i18n";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { logger } from "../../lib/observability";
import type { ApiRuntime } from "../../lib/runtime";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  buildExcelImportTemplateBuffer,
  buildTimestampedExcelFileName,
  createImportErrorReportStream,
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
import { ManagedFileUploadError } from "../storage";

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INLINE_ERRORS = 200;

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
  readonly runtime: ApiRuntime;
  readonly actor: AuthzSnapshot;
  readonly locale: Locale;
}

export interface ImportBatch extends RequestContext {
  readonly actor: AuthzSnapshot & { readonly deptId: number };
  readonly policy: ImportConflictPolicy;
  readonly dictionaries: ExcelDictTranslator;
}

type ValidateRow<Input> = (
  row: ParsedExcelRow,
  report: (field: string, message: string) => void,
) => Promise<Input | undefined>;

export interface ImportDefinition<Key extends string, Input> {
  readonly module: string;
  readonly tag: string;
  readonly path: string;
  readonly permission: PermissionCode;
  readonly policies: readonly ImportConflictPolicy[];
  columns(locale: Locale): readonly ImportColumn<Key>[];
  template(context: RequestContext): Promise<{
    fileName: string;
    dataSheetName: string;
    guidance: Record<Key, Guidance>;
    extraNotes: readonly { title: string; detail: string }[];
  }>;
  reportName(locale: Locale): string;
  preload(context: ImportBatch, rows: readonly ParsedExcelRow[]): Promise<ValidateRow<Input>>;
  commit(context: ImportBatch, inputs: readonly Input[], result: ImportSuccess): Promise<void>;
}

async function readWorkbook(
  file: File,
  columns: readonly ImportColumn<string>[],
  aliases: ReadonlyMap<string, string>,
  locale: Locale,
) {
  const buffer = Buffer.from(await file.arrayBuffer());
  try {
    validateXlsxUploadBuffer({ fileName: file.name, mimeType: file.type, buffer });
    const workbook = await readExcelRowsStream({
      buffer,
      requiredHeaders: columns.filter((column) => column.required).map(({ key }) => key),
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

async function validateBatch<Input>(
  columns: readonly ImportColumn<string>[],
  rows: readonly ParsedExcelRow[],
  validate: ValidateRow<Input>,
) {
  const fields = new Map(columns.map((column) => [column.key, column]));
  const uniqueColumns = columns.flatMap(({ key, unique }) =>
    unique ? [{ key, unique, seen: new Map<string, number>() }] : [],
  );
  const errors: ImportRowError[] = [];
  const inputs: Input[] = [];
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
    const input = await validate(row, report);
    if (input !== undefined) inputs.push(input);
  }
  return { inputs, errors };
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

export function createImportService<Key extends string, Input>(
  definition: ImportDefinition<Key, Input>,
  runtime: ApiRuntime,
) {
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
        [definition.template({ runtime, actor, locale }), loadDictionaries(columns, locale)],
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
      if (actor.deptId === null) throw DomainError.forbidden("errors.importDepartmentRequired");
      const { locale } = preferences;
      const columns = definition.columns(locale);
      const rows = await readWorkbook(file, columns, aliases, locale);
      const batch = {
        runtime,
        actor: { ...actor, deptId: actor.deptId },
        locale,
        policy,
        dictionaries: await loadDictionaries(columns, locale),
      };
      const validate = await definition.preload(batch, rows);
      const { errors, inputs } = await validateBatch(columns, rows, validate);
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
      if (inputs.length !== rows.length)
        throw new Error("An import row has neither a validated input nor an error");
      const result = {
        totalRows: rows.length,
        createdCount: inputs.length,
        updatedCount: 0,
        skippedCount: 0,
        importedCount: inputs.length,
      };
      await definition.commit(batch, inputs, result);
      return result;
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
