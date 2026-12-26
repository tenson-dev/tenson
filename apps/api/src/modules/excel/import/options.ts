import type { Locale } from "@tenson/shared/i18n";
export const DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB Zip Bomb ceiling
export const DEFAULT_MAX_IMPORT_ZIP_ENTRIES = 500;
export const DEFAULT_MAX_IMPORT_CELL_CHARS = 2_000;
export const DEFAULT_MAX_IMPORT_TOTAL_CHARS = 10_000_000;

export interface ExcelImportColumnSpec {
  readonly key: string;
  readonly header: string;
  readonly required?: boolean;
  readonly width?: number;
  readonly example: string;
  readonly description: string;
  readonly dictCode?: string;
  readonly extraHint?: string;
  /** Formats cell as plain text (`@`) in generated template so phone/code values keep leading zeros. */
  readonly textFormat?: boolean;
}

export interface ParsedExcelRow {
  /** 1-based Excel row index (row 1 is header, data starts at row 2). */
  readonly rowNumber: number;
  /** Trimmed cell text keyed by the resolved field or normalized header. */
  readonly cells: Readonly<Record<string, string>>;
}

export interface StreamReadExcelOptions {
  readonly buffer: Buffer;
  readonly requiredHeaders: readonly string[];
  readonly headerAliases?: ReadonlyMap<string, string>;
  readonly headerLabels?: ReadonlyMap<string, string>;
  readonly locale?: Locale;
  readonly maxRows?: number;
  readonly maxCellChars?: number;
  readonly maxTotalChars?: number;
  readonly maxUncompressedBytes?: number;
  readonly maxZipEntries?: number;
}

export interface StreamReadExcelResult {
  readonly headers: readonly string[];
  readonly rows: readonly ParsedExcelRow[];
}
