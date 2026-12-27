import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  hasPermissions,
  type ImportConflictPolicy,
  type ImportRowError,
} from "@tenson/shared";
import { type RegionalPreferences, SUPPORTED_LOCALES } from "@tenson/shared/i18n";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import { logger } from "../../lib/infra/observability";
import type { DatabaseTransaction } from "../authz/service";
import {
  buildTimestampedExcelFileName,
  createImportErrorReportStream,
  type FailedImportRowRecord,
  normalizeExcelHeader,
  type ParsedExcelRow,
  XLSX_MIME_TYPE,
} from "../excel";
import { ManagedFileUploadError } from "../storage";
import {
  createImportMatcher,
  type ImportTarget,
  type MatchedImportRow,
  prepareImportUpdate,
  verifyImportMatches,
} from "./matching";
import type { AnyImportDefinition, ImportBatch, ImportColumn, ImportDefinition } from "./service";

const ERROR_REPORT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_INLINE_ERRORS = 200;

function requireUpdate<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
) {
  const update = definition.matching?.update;
  if (!update) throw new Error("Import update policy requires matching.update");
  return update;
}

export function assertImportDefinition(definition: AnyImportDefinition) {
  if (definition.policies.some((policy) => policy === "update")) requireUpdate(definition);
  const { matching } = definition;
  if (matching?.update?.fields.some((field) => matching.keys.includes(field))) {
    throw new Error("Import match keys cannot be editable");
  }
}

export function buildHeaderAliases(definition: AnyImportDefinition): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const locale of SUPPORTED_LOCALES) {
    for (const { key, header } of definition.columns(locale)) {
      aliases.set(normalizeExcelHeader(key).toLowerCase(), key);
      aliases.set(normalizeExcelHeader(header).toLowerCase(), key);
    }
  }
  return aliases;
}

export function availablePolicies(
  definition: AnyImportDefinition,
  actor: AuthzSnapshot,
): readonly ImportConflictPolicy[] {
  return definition.policies.filter(
    (policy) =>
      policy !== "update" ||
      hasPermissions(actor.permissions, actor.isSuperAdmin, requireUpdate(definition).permission),
  );
}

export function requiredImportHeaders(
  definition: AnyImportDefinition,
  columns: readonly ImportColumn<string>[],
  policy: ImportConflictPolicy,
) {
  const required = new Set<string>(definition.matching?.keys);
  if (policy === "error") {
    for (const column of columns) if (column.required) required.add(column.key);
  }
  return [...required];
}

// One validator per workbook pass. Only the first row for each unique value survives a batch.
export function createImportValidator<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
  columns: readonly ImportColumn<Key>[],
) {
  const { matching } = definition;
  const fields = new Map<string, ImportColumn<Key>>(columns.map((column) => [column.key, column]));
  const uniqueColumns = columns.flatMap(({ key, unique }) =>
    unique ? [{ key, unique, seen: new Map<string, number>() }] : [],
  );

  return async (batch: ImportBatch, rows: readonly ParsedExcelRow[]) => {
    const t = createApiTranslator(batch.locale);
    const source = {
      rows,
      candidates(key: Key) {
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
    const errors: ImportRowError[] = [];
    const creates: Input[] = [];
    const matches: MatchedImportRow<Key, Target>[] = [];
    const failedRows: FailedImportRowRecord[] = [];
    for (const row of rows) {
      const start = errors.length;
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
      if (!matching || !hit || hit.kind === "create") {
        const input = await validate(row, report);
        if (input !== undefined) creates.push(input);
      } else if (hit.kind !== "matched") {
        report(hit.key, t(hit.kind === "missing" ? "excel.matchRequired" : "excel.uniqueConflict"));
      } else if (batch.policy === "error") {
        report(matching.keys[0], t("excel.uniqueConflict"));
      } else if (batch.policy === "skip") {
        matches.push({ kind: "skip", target: hit.target, unique: hit.unique, values: {} });
      } else {
        const update = requireUpdate(definition);
        const prepared = prepareImportUpdate(hit.target, update.fields, cells, (values) =>
          update.validate(batch, values, report),
        );
        if (prepared) matches.push({ ...prepared, unique: hit.unique });
      }

      if (errors.length > start) {
        const reasons = errors
          .slice(start)
          .map(({ fieldLabel, message }) => `[${fieldLabel}] ${message}`);
        failedRows.push({
          rowNumber,
          cells,
          errorSummary: reasons.join(batch.locale === "en-US" ? "; " : "；"),
        });
      }
    }

    const authorize = async (tx: DatabaseTransaction) => {
      const { runtime, actor, policy } = batch;
      const current = await runtime.authzService.getLockedSnapshot(tx, actor.userId);
      if (
        !current ||
        current.deptId !== actor.deptId ||
        !hasPermissions(current.permissions, current.isSuperAdmin, definition.permission) ||
        !availablePolicies(definition, current).includes(policy)
      )
        throw DomainError.conflict("errors.importConflict");
      return current;
    };
    const verifyMatches = (locked: readonly Target[]) => {
      if (matching) verifyImportMatches(columns, matching.keys, matches, locked);
    };
    const updatedCount = matches.filter(({ kind }) => kind === "update").length;
    const result = {
      totalRows: rows.length,
      createdCount: creates.length,
      updatedCount,
      skippedCount: matches.length - updatedCount,
      importedCount: creates.length + updatedCount,
    };
    return { errors, failedRows, result, plan: { creates, matches, authorize, verifyMatches } };
  };
}

export async function uploadImportErrorReport(
  definition: AnyImportDefinition,
  batch: ImportBatch,
  columns: readonly ImportColumn<string>[],
  preferences: RegionalPreferences,
  failedRowBatches:
    | Iterable<readonly FailedImportRowRecord[]>
    | AsyncIterable<readonly FailedImportRowRecord[]>,
) {
  const {
    runtime: { fileStorage },
    actor,
    locale,
  } = batch;
  const { module } = definition;
  const { stream, completion } = createImportErrorReportStream({
    columns,
    failedRowBatches,
    preferences,
  });
  try {
    const [managedFile] = await Promise.all([
      fileStorage.createManagedFileFromStream({
        originalName: buildTimestampedExcelFileName(
          definition.reportName(locale),
          preferences.timezone,
        ),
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

    return { fileId: managedFile.id, fileName: managedFile.originalName, uploadFailed: false };
  } catch (error) {
    stream.destroy();
    if (!(error instanceof ManagedFileUploadError)) throw error;
    logger.warn({ scope: "imports:report", module }, "Failed to upload import error report");
    return { fileId: null, fileName: null, uploadFailed: true };
  }
}
