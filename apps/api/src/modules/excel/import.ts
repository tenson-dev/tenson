import { PassThrough } from "node:stream";

import ExcelJS from "exceljs";

import { createExcelDictTranslator, type ExcelDictTranslator } from "./dict-translator";
import { createExcelPassThroughStream, type ExcelColumnDef, XLSX_MIME_TYPE } from "./engine";

export const DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB Zip Bomb ceiling
export const DEFAULT_MAX_IMPORT_ZIP_ENTRIES = 500;
export const DEFAULT_MAX_IMPORT_ROWS = 5_000;
export const DEFAULT_MAX_IMPORT_CELL_CHARS = 2_000;
export const DEFAULT_MAX_IMPORT_TOTAL_CHARS = 10_000_000;

const ALLOWED_XLSX_MIME_TYPES = new Set<string>([
  XLSX_MIME_TYPE,
  "application/octet-stream",
  "application/zip",
  "application/x-zip-compressed",
]);

const HEADER_FILL: ExcelJS.Fill = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFF3F4F6" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD1D5DB" } },
  left: { style: "thin", color: { argb: "FFD1D5DB" } },
  bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
  right: { style: "thin", color: { argb: "FFD1D5DB" } },
};

export type ExcelImportErrorCode =
  | "INVALID_FILE"
  | "FILE_TOO_LARGE"
  | "MISSING_HEADERS"
  | "EMPTY_WORKBOOK"
  | "ROW_LIMIT_EXCEEDED"
  | "ZIP_BOMB_LIMIT"
  | "MALFORMED_WORKBOOK";

export class ExcelImportError extends Error {
  readonly code: ExcelImportErrorCode;

  constructor(code: ExcelImportErrorCode, message: string) {
    super(message);
    this.name = "ExcelImportError";
    this.code = code;
  }
}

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
  /** Trimmed cell text keyed by normalized header name. */
  readonly cells: Readonly<Record<string, string>>;
}

export interface StreamReadExcelOptions {
  readonly buffer: Buffer;
  readonly requiredHeaders: readonly string[];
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

/**
 * Strips trailing `*` or `（必填）` annotations from template headers so edited templates still match cleanly.
 */
export function normalizeExcelHeader(raw: string): string {
  return raw
    .trim()
    .replace(/\s*[（(]必填[)）]\s*$/u, "")
    .replace(/\s*\*\s*$/, "")
    .trim();
}

/**
 * Extracts a safe string representation from any ExcelJS cell value (primitive, richText, hyperlink, formula).
 */
export function extractExcelCellText(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "object") {
    const obj = value as {
      text?: unknown;
      result?: unknown;
      richText?: Array<{ text?: unknown }>;
    };
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("")
        .trim();
    }
    if (typeof obj.text === "string") {
      return obj.text.trim();
    }
    if (obj.result !== undefined && obj.result !== null) {
      return extractExcelCellText(obj.result);
    }
  }
  return "";
}

/**
 * Validates uploaded `.xlsx` file metadata, size limit, and ZIP magic signature (`PK\x03\x04`)
 * before handing the buffer to the streaming XML reader.
 */
export function validateXlsxUploadBuffer(input: {
  readonly fileName: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
  readonly maxSizeBytes?: number;
}): void {
  const maxSizeBytes = input.maxSizeBytes ?? DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES;
  const trimmedName = input.fileName.trim();
  if (!trimmedName.toLowerCase().endsWith(".xlsx")) {
    throw new ExcelImportError("INVALID_FILE", "仅支持上传 .xlsx 格式的 Excel 文件");
  }

  const normalizedMime = input.mimeType.trim().toLowerCase().split(";")[0] ?? "";
  if (normalizedMime.length > 0 && !ALLOWED_XLSX_MIME_TYPES.has(normalizedMime)) {
    throw new ExcelImportError(
      "INVALID_FILE",
      `不支持的文件类型（${normalizedMime}），请上传 .xlsx 文件`,
    );
  }

  if (input.buffer.byteLength === 0) {
    throw new ExcelImportError("INVALID_FILE", "上传的 Excel 文件为空");
  }

  if (input.buffer.byteLength > maxSizeBytes) {
    const maxMb = Math.max(1, Math.round(maxSizeBytes / (1024 * 1024)));
    throw new ExcelImportError("FILE_TOO_LARGE", `上传文件大小不能超过 ${maxMb} MB`);
  }

  const hasZipMagic =
    input.buffer.byteLength >= 4 &&
    input.buffer[0] === 0x50 &&
    input.buffer[1] === 0x4b &&
    input.buffer[2] === 0x03 &&
    input.buffer[3] === 0x04;
  if (!hasZipMagic) {
    throw new ExcelImportError("INVALID_FILE", "文件内容不是有效的 .xlsx（OOXML）压缩包");
  }
}

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_DIR_SIGNATURE = 0x02014b50;

interface ZipInspectionResult {
  readonly entryCount: number;
  readonly totalUncompressedBytes: number;
  readonly hasOutOfOrderWorkbookEntries: boolean;
}

/**
 * Inspects the ZIP Central Directory headers in `buffer` BEFORE any decompression occurs.
 * Enforces entry count and cumulative uncompressed byte ceilings to neutralize Zip Bombs,
 * and detects whether worksheet XML precedes `workbook.xml` / `sharedStrings.xml` in ZIP order.
 */
export function inspectZipArchiveSafety(
  buffer: Buffer,
  options: { readonly maxUncompressedBytes?: number; readonly maxZipEntries?: number } = {},
): ZipInspectionResult {
  const maxUncompressedBytes =
    options.maxUncompressedBytes ?? DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES;
  const maxZipEntries = options.maxZipEntries ?? DEFAULT_MAX_IMPORT_ZIP_ENTRIES;

  if (buffer.byteLength < 22) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "Excel 压缩包结构不完整");
  }

  const searchStart = Math.max(0, buffer.byteLength - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.byteLength - 22; i >= searchStart; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "无法读取 Excel（ZIP）中央目录索引");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxZipEntries) {
    throw new ExcelImportError(
      "ZIP_BOMB_LIMIT",
      `压缩包内文件数量（${totalEntries}）超过安全上限（${maxZipEntries}），已拒绝解析`,
    );
  }

  if (centralDirOffset + centralDirSize > buffer.byteLength) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "Excel 压缩包中央目录偏移异常");
  }

  let offset = centralDirOffset;
  let totalUncompressedBytes = 0;
  let firstWorksheetIdx = -1;
  let workbookIdx = -1;
  let sharedStringsIdx = -1;
  let entryCount = 0;

  while (offset + 46 <= centralDirOffset + centralDirSize && entryCount < totalEntries) {
    if (buffer.readUInt32LE(offset) !== ZIP_CENTRAL_DIR_SIGNATURE) {
      throw new ExcelImportError("MALFORMED_WORKBOOK", "Excel 压缩包条目签名异常");
    }

    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const fileNameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);

    if (offset + 46 + fileNameLen + extraLen + commentLen > buffer.byteLength) {
      throw new ExcelImportError("MALFORMED_WORKBOOK", "Excel 压缩包条目长度越界");
    }

    // Reject ZIP64 sentinel (0xFFFFFFFF) as oversized for an Excel import upload
    if (uncompressedSize === 0xffffffff) {
      throw new ExcelImportError("ZIP_BOMB_LIMIT", "检测到超大 ZIP64 条目，已拒绝解析");
    }

    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > maxUncompressedBytes) {
      const maxMb = Math.max(1, Math.round(maxUncompressedBytes / (1024 * 1024)));
      throw new ExcelImportError(
        "ZIP_BOMB_LIMIT",
        `工作簿解压后体积超过安全上限（${maxMb} MB），疑似 Zip Bomb，已中止解析`,
      );
    }

    const entryName = buffer.toString("utf8", offset + 46, offset + 46 + fileNameLen);
    if (firstWorksheetIdx === -1 && /^xl\/worksheets\/sheet\d+\.xml$/.test(entryName)) {
      firstWorksheetIdx = entryCount;
    } else if (entryName === "xl/workbook.xml") {
      workbookIdx = entryCount;
    } else if (entryName === "xl/sharedStrings.xml") {
      sharedStringsIdx = entryCount;
    }

    entryCount += 1;
    offset += 46 + fileNameLen + extraLen + commentLen;
  }

  const hasOutOfOrderWorkbookEntries =
    firstWorksheetIdx !== -1 &&
    ((workbookIdx !== -1 && firstWorksheetIdx < workbookIdx) ||
      (sharedStringsIdx !== -1 && firstWorksheetIdx < sharedStringsIdx));

  return {
    entryCount,
    totalUncompressedBytes,
    hasOutOfOrderWorkbookEntries,
  };
}

/**
 * Streams rows from the first worksheet of an `.xlsx` buffer with pre-decompression Zip Bomb
 * inspection, ExcelJS `WorkbookReader` streaming, and safe handling for `.xlsx` files whose
 * ZIP central directory places `sheet1.xml` ahead of `sharedStrings.xml` / `workbook.xml`.
 */
export async function readExcelRowsStream(
  options: StreamReadExcelOptions,
): Promise<StreamReadExcelResult> {
  const maxRows = options.maxRows ?? DEFAULT_MAX_IMPORT_ROWS;
  const maxCellChars = options.maxCellChars ?? DEFAULT_MAX_IMPORT_CELL_CHARS;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_IMPORT_TOTAL_CHARS;

  const zipSafety = inspectZipArchiveSafety(options.buffer, {
    maxUncompressedBytes: options.maxUncompressedBytes,
    maxZipEntries: options.maxZipEntries,
  });

  let headers: string[] = [];
  const rows: ParsedExcelRow[] = [];
  let totalChars = 0;
  let foundWorksheet = false;

  const processRowValues = (rowNumber: number, rawValues: unknown): void => {
    const cellsList: string[] = [];
    if (Array.isArray(rawValues)) {
      for (let col = 1; col < rawValues.length; col += 1) {
        const text = extractExcelCellText(rawValues[col]);
        if (text.length > maxCellChars) {
          throw new ExcelImportError(
            "ZIP_BOMB_LIMIT",
            `第 ${rowNumber} 行单元格内容超过 ${maxCellChars} 字符限制，已中止解析`,
          );
        }
        totalChars += text.length;
        if (totalChars > maxTotalChars) {
          throw new ExcelImportError(
            "ZIP_BOMB_LIMIT",
            "工作簿解压后的文本总量超出安全上限，已中止解析",
          );
        }
        cellsList.push(text);
      }
    }

    if (rowNumber === 1) {
      headers = cellsList.map(normalizeExcelHeader);
      const headerSet = new Set(headers.filter(Boolean));
      const missing = options.requiredHeaders.filter((req) => !headerSet.has(req));
      if (missing.length > 0) {
        throw new ExcelImportError("MISSING_HEADERS", `导入模板缺少必需列：${missing.join("、")}`);
      }
      return;
    }

    if (headers.length === 0) {
      throw new ExcelImportError("MISSING_HEADERS", "导入文件首行表头不能为空");
    }

    if (cellsList.every((val) => val.length === 0)) {
      return;
    }

    if (rows.length >= maxRows) {
      throw new ExcelImportError(
        "ROW_LIMIT_EXCEEDED",
        `单次导入数据量超过上限（最多 ${maxRows} 行），请拆分文件后重试`,
      );
    }

    const record: Record<string, string> = {};
    for (let idx = 0; idx < headers.length; idx += 1) {
      const headerName = headers[idx];
      if (!headerName) continue;
      record[headerName] = cellsList[idx] ?? "";
    }

    rows.push({ rowNumber, cells: record });
  };

  if (!zipSafety.hasOutOfOrderWorkbookEntries) {
    const sourceStream = new PassThrough();
    sourceStream.end(options.buffer);
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(sourceStream, {
      entries: "emit",
      sharedStrings: "cache",
      worksheets: "emit",
    });

    let abortError: ExcelImportError | null = null;
    try {
      for await (const worksheet of reader) {
        if (foundWorksheet) {
          continue;
        }
        foundWorksheet = true;

        for await (const row of worksheet) {
          try {
            processRowValues(row.number, row.values);
          } catch (err) {
            if (err instanceof ExcelImportError) {
              abortError = err;
              sourceStream.destroy();
              break;
            }
            throw err;
          }
        }

        if (abortError) {
          break;
        }
      }
    } catch (error) {
      if (abortError) {
        throw abortError;
      }
      if (error instanceof ExcelImportError) {
        throw error;
      }
      throw new ExcelImportError(
        "MALFORMED_WORKBOOK",
        "无法解析 Excel 文件，请确认文件未损坏且为标准 .xlsx 格式",
      );
    }

    if (abortError) {
      throw abortError;
    }
  } else {
    // ExcelJS 4.4.0's `WorkbookReader` drops trailing entries when `sheet1.xml` precedes
    // `sharedStrings.xml` or `workbook.xml` in ZIP order. Since `inspectZipArchiveSafety`
    // has already enforced entry-count and uncompressed-byte Zip Bomb limits, load safely.
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(options.buffer as unknown as ArrayBuffer);
    } catch {
      throw new ExcelImportError(
        "MALFORMED_WORKBOOK",
        "无法解析 Excel 文件，请确认文件未损坏且为标准 .xlsx 格式",
      );
    }

    const firstSheet = workbook.worksheets[0];
    if (firstSheet) {
      foundWorksheet = true;
      firstSheet.eachRow({ includeEmpty: false }, (row) => {
        processRowValues(row.number, row.values);
      });
    }
  }

  if (!foundWorksheet || headers.length === 0) {
    throw new ExcelImportError("EMPTY_WORKBOOK", "Excel 工作簿中未检测到有效表头");
  }

  if (rows.length === 0) {
    throw new ExcelImportError("EMPTY_WORKBOOK", "Excel 文件中未包含任何待导入的数据行");
  }

  return { headers, rows };
}

/**
 * Generates a styled two-sheet `.xlsx` import template buffer:
 * - Sheet 1 (`dataSheetName`): standard headers + one realistic example row
 * - Sheet 2 (`填写说明`): field instructions, live Dictionary allowed labels, and optional hints
 */
export async function buildExcelImportTemplateBuffer(options: {
  readonly dataSheetName: string;
  readonly columns: readonly ExcelImportColumnSpec[];
  readonly dictTranslator?: ExcelDictTranslator;
  readonly extraNotes?: readonly { readonly title: string; readonly detail: string }[];
}): Promise<Buffer> {
  const dictTranslator = options.dictTranslator ?? createExcelDictTranslator({});
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();

  const dataSheet = workbook.addWorksheet(options.dataSheetName, {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  dataSheet.columns = options.columns.map((col) => ({
    header: col.header,
    key: col.key,
    width: col.width ?? 20,
    style: col.textFormat ? { numFmt: "@" } : undefined,
  }));

  const headerRow = dataSheet.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell, colNumber) => {
    const colSpec = options.columns[colNumber - 1];
    cell.font = {
      bold: true,
      size: 11,
      color: colSpec?.required ? { argb: "FFB91C1C" } : { argb: "FF111827" },
    };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  const exampleRow = dataSheet.addRow(options.columns.map((col) => col.example));
  exampleRow.height = 20;
  exampleRow.eachCell((cell, colNumber) => {
    const colSpec = options.columns[colNumber - 1];
    if (colSpec?.textFormat) {
      cell.numFmt = "@";
    }
    cell.font = { size: 10, color: { argb: "FF4B5563" } };
    cell.border = THIN_BORDER;
  });

  const guideSheet = workbook.addWorksheet("填写说明", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  guideSheet.columns = [
    { header: "列名", key: "header", width: 18 },
    { header: "是否必填", key: "required", width: 12 },
    { header: "字段说明", key: "description", width: 42 },
    { header: "字典 / 可选值参考", key: "allowedValues", width: 34 },
    { header: "填写示例", key: "example", width: 24 },
  ];

  const guideHeader = guideSheet.getRow(1);
  guideHeader.height = 24;
  guideHeader.eachCell((cell) => {
    cell.font = { bold: true, size: 11 };
    cell.fill = HEADER_FILL;
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = THIN_BORDER;
  });

  for (const col of options.columns) {
    const allowedLabels = col.dictCode ? dictTranslator.getAllowedLabels(col.dictCode) : [];
    const hintParts: string[] = [];
    if (allowedLabels.length > 0) {
      hintParts.push(`可选字典值：${allowedLabels.join(" / ")}`);
    }
    if (col.extraHint) {
      hintParts.push(col.extraHint);
    }
    const row = guideSheet.addRow({
      header: col.header,
      required: col.required ? "必填" : "选填",
      description: col.description,
      allowedValues: hintParts.join("；") || "-",
      example: col.example,
    });
    row.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true };
    });
  }

  if (options.extraNotes && options.extraNotes.length > 0) {
    guideSheet.addRow([]);
    for (const note of options.extraNotes) {
      const noteRow = guideSheet.addRow({
        header: note.title,
        required: "-",
        description: note.detail,
        allowedValues: "-",
        example: "-",
      });
      noteRow.eachCell((cell) => {
        cell.border = THIN_BORDER;
        cell.alignment = { vertical: "middle", wrapText: true };
      });
    }
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(rawBuffer);
}

export interface FailedImportRowRecord {
  readonly rowNumber: number;
  readonly cells: Readonly<Record<string, string>>;
  readonly errorSummary: string;
}

/**
 * Streams a failed-row `.xlsx` error report with original row number, original columns
 * (excluding sensitive plaintext columns if omitted by caller), and a trailing `错误原因` column.
 */
export function createImportErrorReportStream(options: {
  readonly sheetName?: string;
  readonly columns: readonly {
    readonly key: string;
    readonly header: string;
    readonly width?: number;
    readonly sanitizeValue?: (value: string) => string;
  }[];
  readonly failedRows: readonly FailedImportRowRecord[];
}) {
  const reportColumns: ExcelColumnDef<FailedImportRowRecord>[] = [
    {
      key: "rowNumber",
      header: "原行号",
      width: 10,
      align: "center",
      value: (row) => row.rowNumber,
    },
    ...options.columns.map((col): ExcelColumnDef<FailedImportRowRecord> => ({
      key: col.key,
      header: col.header,
      width: col.width ?? 18,
      value: (row) => {
        const raw = row.cells[col.header] ?? "";
        return col.sanitizeValue ? col.sanitizeValue(raw) : raw;
      },
    })),
    {
      key: "errorSummary",
      header: "错误原因",
      width: 48,
      value: (row) => row.errorSummary,
    },
  ];

  return createExcelPassThroughStream({
    sheetName: options.sheetName ?? "导入错误明细",
    columns: reportColumns,
    batches: [options.failedRows],
  });
}
