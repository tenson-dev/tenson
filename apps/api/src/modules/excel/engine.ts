import { PassThrough, type Writable } from "node:stream";

import { DEFAULT_SYNC_EXPORT_MAX_ROWS, maskPhone, XLSX_MIME_TYPE } from "@workspace/shared";
import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@workspace/shared/i18n";
import ExcelJS from "exceljs";

import { createApiFormatter, createApiTranslator } from "../../lib/i18n";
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
  readonly preferences?: RegionalPreferences;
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

// Neutralize OWASP spreadsheet formula injection prefixes (including leading whitespace/control chars).
// oxlint-disable-next-line no-control-regex -- Intentionally matches ASCII control characters to prevent Excel formula injection.
const FORMULA_INJECTION_PREFIX_RE = /^[\s\u0000-\u001f]*[=+\-@\t\r]/;

/**
 * Default phone cell masking helper shared across declarative export column configs.
 */
export function maskPhoneCell(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return maskPhone(value) ?? "";
}

function createExcelCellFormats(preferences: RegionalPreferences) {
  const format = createApiFormatter(preferences);
  const t = createApiTranslator(preferences.locale);
  return {
    date: (date: Date) =>
      Number.isNaN(date.getTime())
        ? ""
        : format.dateTime(date, {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
          }),
    boolean: (value: boolean) => t(value ? "excel.true" : "excel.false"),
  };
}

export function buildTimestampedExcelFileName(
  prefix: string,
  timezone: string,
  now: Date = new Date(),
): string {
  // A sortable timestamp stays safe for filenames, and its clock follows the export Time Zone.
  const stamp = new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .format(now)
    .replaceAll(/[-:]/g, "")
    .replace(" ", "_");
  return prefix + "_" + stamp + ".xlsx";
}

/** Projects a value through Dictionary translation, masking and formula-prefix neutralization. */
function formatExcelCellValue<TRow>(
  column: ExcelColumnDef<TRow>,
  row: TRow,
  dictTranslator: ExcelDictTranslator,
  formats: ReturnType<typeof createExcelCellFormats>,
): string | number {
  const raw = column.value(row);
  if (raw === null || raw === undefined) {
    return "";
  }

  let formatted: string | number;
  if (raw instanceof Date) {
    formatted = formats.date(raw);
  } else if (typeof raw === "boolean") {
    formatted = formats.boolean(raw);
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
  const formats = createExcelCellFormats(options.preferences ?? DEFAULT_REGIONAL_PREFERENCES);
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
      const values = columns.map((col) => formatExcelCellValue(col, item, dictTranslator, formats));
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
