import { PassThrough, type Writable } from "node:stream";

import { DEFAULT_SYNC_EXPORT_MAX_ROWS, maskPhone, XLSX_MIME_TYPE } from "@workspace/shared";
import ExcelJS from "exceljs";

import { createExcelDictTranslator, type ExcelDictTranslator } from "./dict-translator";

export { DEFAULT_SYNC_EXPORT_MAX_ROWS, XLSX_MIME_TYPE };

export type ExcelCellRawValue = string | number | boolean | Date | null | undefined;

export interface ExcelColumnDef<TRow> {
  readonly key: string;
  readonly header: string;
  readonly groupHeader?: string;
  readonly width?: number;
  readonly align?: "left" | "center" | "right";
  readonly dictCode?: string;
  readonly mask?: (value: string | null | undefined, row: TRow) => string;
  readonly value: (row: TRow) => ExcelCellRawValue;
}

export interface StreamExcelWorkbookOptions<TRow> {
  readonly sheetName: string;
  readonly columns: readonly ExcelColumnDef<TRow>[];
  readonly batches: AsyncIterable<readonly TRow[]> | Iterable<readonly TRow[]>;
  readonly dictTranslator?: ExcelDictTranslator;
  readonly stream: Writable;
}

export interface StreamExcelWorkbookResult {
  readonly totalRows: number;
}

const HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF3F4F6" },
};

const GROUP_HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFE5E7EB" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD1D5DB" } },
  left: { style: "thin", color: { argb: "FFD1D5DB" } },
  bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
  right: { style: "thin", color: { argb: "FFD1D5DB" } },
};

const FORMULA_INJECTION_PREFIX_RE = /^[=@]/;

/**
 * Default phone cell masking helper shared across declarative export column configs.
 */
export function maskPhoneCell(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return maskPhone(value) ?? "";
}

/**
 * Formats an ISO timestamp or `Date` into `YYYY-MM-DD HH:mm:ss` (UTC+8 Asia/Shanghai) for Excel cells.
 */
export function formatExportDateTime(input: string | Date | null | undefined): string {
  if (!input) {
    return "";
  }
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const shanghaiMs = date.getTime() + 8 * 60 * 60 * 1000;
  const shifted = new Date(shanghaiMs);
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(shifted.getUTCDate()).padStart(2, "0");
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mi = String(shifted.getUTCMinutes()).padStart(2, "0");
  const ss = String(shifted.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

/**
 * Builds a UTC+8 (Asia/Shanghai) timestamped `.xlsx` filename shared across exports and error reports.
 */
export function buildTimestampedExcelFileName(prefix: string, now: Date = new Date()): string {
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
  return `${prefix}_${stamp}.xlsx`;
}

/**
 * Evaluates a declarative column definition for one row, applying Dictionary translation,
 * optional masking, date formatting, and formula-prefix neutralization.
 */
export function formatExcelCellValue<TRow>(
  column: ExcelColumnDef<TRow>,
  row: TRow,
  dictTranslator: ExcelDictTranslator,
): string | number {
  const raw = column.value(row);
  if (raw === null || raw === undefined) {
    return "";
  }

  let formatted: string | number;
  if (raw instanceof Date) {
    formatted = formatExportDateTime(raw);
  } else if (typeof raw === "boolean") {
    formatted = raw ? "是" : "否";
  } else if (typeof raw === "number") {
    formatted = raw;
  } else {
    formatted = raw;
  }

  if (column.dictCode) {
    formatted = dictTranslator.toLabel(column.dictCode, String(formatted));
  }

  if (column.mask) {
    formatted = column.mask(typeof formatted === "string" ? formatted : String(formatted), row);
  }

  if (typeof formatted === "string" && FORMULA_INJECTION_PREFIX_RE.test(formatted)) {
    return `'${formatted}`;
  }

  return formatted;
}

function sanitizeSheetName(raw: string): string {
  const cleaned = raw.replace(/[\\/*?:[\]]/g, "_").trim();
  if (cleaned.length === 0) {
    return "Sheet1";
  }
  return cleaned.length > 31 ? cleaned.slice(0, 31) : cleaned;
}

/**
 * Streams a styled `.xlsx` workbook directly into `options.stream` using ExcelJS `WorkbookWriter`.
 * Supports single-level and grouped two-level headers while keeping heap memory bounded.
 */
export async function streamExcelWorkbookToWritable<TRow>(
  options: StreamExcelWorkbookOptions<TRow>,
): Promise<StreamExcelWorkbookResult> {
  const { columns, batches, stream } = options;
  const dictTranslator = options.dictTranslator ?? createExcelDictTranslator({});
  const hasGroupHeaders = columns.some(
    (col) => typeof col.groupHeader === "string" && col.groupHeader.trim().length > 0,
  );

  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream,
    useStyles: true,
    useSharedStrings: false,
  });

  const worksheet = workbook.addWorksheet(sanitizeSheetName(options.sheetName), {
    views: [{ state: "frozen", ySplit: hasGroupHeaders ? 2 : 1 }],
  });

  worksheet.columns = columns.map((col) => ({
    key: col.key,
    width: col.width ?? 18,
    style: {
      alignment: {
        vertical: "middle",
        horizontal: col.align ?? "left",
      },
    },
  }));

  if (hasGroupHeaders) {
    const topRowValues = columns.map((col) => col.groupHeader?.trim() || col.header);
    const subRowValues = columns.map((col) => (col.groupHeader?.trim() ? col.header : ""));

    const topRow = worksheet.addRow(topRowValues);
    topRow.height = 24;
    topRow.eachCell((cell) => {
      cell.font = { bold: true, size: 11 };
      cell.fill = GROUP_HEADER_FILL;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = THIN_BORDER;
    });

    const subRow = worksheet.addRow(subRowValues);
    subRow.height = 22;
    subRow.eachCell((cell) => {
      cell.font = { bold: true, size: 10 };
      cell.fill = HEADER_FILL;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = THIN_BORDER;
    });

    let colIdx = 1;
    while (colIdx <= columns.length) {
      const current = columns[colIdx - 1];
      const groupName = current?.groupHeader?.trim() ?? "";
      if (!groupName) {
        worksheet.mergeCells(1, colIdx, 2, colIdx);
        colIdx += 1;
        continue;
      }

      let endCol = colIdx;
      while (
        endCol < columns.length &&
        (columns[endCol]?.groupHeader?.trim() ?? "") === groupName
      ) {
        endCol += 1;
      }

      if (endCol > colIdx) {
        worksheet.mergeCells(1, colIdx, 1, endCol);
      }
      colIdx = endCol + 1;
    }

    topRow.commit();
    subRow.commit();
  } else {
    const headerRow = worksheet.addRow(columns.map((col) => col.header));
    headerRow.height = 24;
    headerRow.eachCell((cell) => {
      cell.font = { bold: true, size: 11 };
      cell.fill = HEADER_FILL;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = THIN_BORDER;
    });
    headerRow.commit();
  }

  let totalRows = 0;
  for await (const batch of batches) {
    for (const item of batch) {
      const values = columns.map((col) => formatExcelCellValue(col, item, dictTranslator));
      const row = worksheet.addRow(values);
      row.commit();
      totalRows += 1;
    }
  }

  worksheet.commit();
  await workbook.commit();

  return { totalRows };
}

/**
 * Pumps a streaming `.xlsx` workbook into a `PassThrough` readable stream suitable for
 * either Hono HTTP streaming responses (`Readable.toWeb`) or S3 multipart `Upload`.
 */
export function createExcelPassThroughStream<TRow>(
  options: Omit<StreamExcelWorkbookOptions<TRow>, "stream">,
): {
  readonly stream: PassThrough;
  readonly completion: Promise<StreamExcelWorkbookResult>;
} {
  const passThrough = new PassThrough();
  const completion = streamExcelWorkbookToWritable({
    ...options,
    stream: passThrough,
  }).catch((error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    passThrough.destroy(err);
    throw err;
  });

  // Prevent unhandled rejection if caller aborts stream before awaiting `completion`.
  completion.catch(() => undefined);

  return { stream: passThrough, completion };
}
