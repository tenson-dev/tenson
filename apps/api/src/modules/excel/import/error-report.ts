import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@tenson/shared/i18n";

import { createApiTranslator } from "../../../lib/http/i18n";
import { createExcelPassThroughStream, type ExcelColumnDef } from "../engine";

export interface FailedImportRowRecord {
  readonly rowNumber: number;
  readonly cells: Readonly<Record<string, string>>;
  readonly errorSummary: string;
}

export function createImportErrorReportStream(options: {
  readonly sheetName?: string;
  readonly columns: readonly {
    readonly key: string;
    readonly header: string;
    readonly width?: number;
    readonly sanitizeValue?: (value: string) => string;
  }[];
  readonly failedRows?: readonly FailedImportRowRecord[];
  readonly failedRowBatches?:
    | Iterable<readonly FailedImportRowRecord[]>
    | AsyncIterable<readonly FailedImportRowRecord[]>;
  readonly preferences?: RegionalPreferences;
}) {
  const preferences = options.preferences ?? DEFAULT_REGIONAL_PREFERENCES;
  const t = createApiTranslator(preferences.locale);
  const reportColumns: ExcelColumnDef<FailedImportRowRecord>[] = [
    {
      key: "rowNumber",
      header: t("excel.originalRow"),
      width: 10,
      align: "center",
      value: (row) => row.rowNumber,
    },
    ...options.columns.map((col): ExcelColumnDef<FailedImportRowRecord> => ({
      key: col.key,
      header: col.header,
      width: col.width ?? 18,
      value: (row) => {
        const raw = row.cells[col.key] ?? "";
        return col.sanitizeValue ? col.sanitizeValue(raw) : raw;
      },
    })),
    {
      key: "errorSummary",
      header: t("excel.errorReason"),
      width: 48,
      value: (row) => row.errorSummary,
    },
  ];

  return createExcelPassThroughStream({
    sheetName: options.sheetName ?? t("excel.errorReportSheet"),
    preferences,
    columns: reportColumns,
    batches: options.failedRowBatches ?? [options.failedRows ?? []],
  });
}
