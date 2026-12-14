import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable, Transform } from "node:stream";

import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  DEFAULT_MAX_IMPORT_ROWS,
  MAX_IMPORT_ROW_POSITIONS,
  type MessageParams,
  validateXlsxFileMeta,
} from "@workspace/shared";
import {
  DEFAULT_LOCALE,
  DEFAULT_REGIONAL_PREFERENCES,
  type Locale,
  type RegionalPreferences,
} from "@workspace/shared/i18n";
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate";

import { type ErrorMessageKey, localizeError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { createExcelDictTranslator, type ExcelDictTranslator } from "./dict-translator";
import { createExcelPassThroughStream, type ExcelColumnDef } from "./engine";

export { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, DEFAULT_MAX_IMPORT_ROWS };
export const DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MiB Zip Bomb ceiling
export const DEFAULT_MAX_IMPORT_ZIP_ENTRIES = 500;
export const DEFAULT_MAX_IMPORT_CELL_CHARS = 2_000;
export const DEFAULT_MAX_IMPORT_TOTAL_CHARS = 10_000_000;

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
  | "INVALID_HEADERS"
  | "EMPTY_WORKBOOK"
  | "ROW_LIMIT_EXCEEDED"
  | "ROW_POSITION_EXCEEDED"
  | "ZIP_BOMB_LIMIT"
  | "MALFORMED_WORKBOOK";

export class ExcelImportError extends Error {
  readonly code: ExcelImportErrorCode;

  constructor(
    code: ExcelImportErrorCode,
    readonly messageKey: ErrorMessageKey,
    readonly messageParams?: MessageParams,
  ) {
    super(localizeError(DEFAULT_LOCALE, messageKey, messageParams));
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

export function normalizeExcelHeader(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/^[\s*]+|[\s*]+$/gu, "")
    .replace(/\((?:必填|必須|required)\)$/iu, "")
    .replace(/[\s*]+$/gu, "")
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
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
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
      return obj.richText.map((part) => (typeof part.text === "string" ? part.text : "")).join("");
    }
    if (typeof obj.text === "string") {
      return obj.text;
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
  const metaCheck = validateXlsxFileMeta({
    fileName: input.fileName,
    mimeType: input.mimeType,
    sizeBytes: input.buffer.byteLength,
    maxSizeBytes,
  });
  if (!metaCheck.ok) {
    throw new ExcelImportError(metaCheck.code, metaCheck.messageKey, metaCheck.messageParams);
  }

  const hasZipMagic =
    input.buffer.byteLength >= 4 &&
    input.buffer[0] === 0x50 &&
    input.buffer[1] === 0x4b &&
    input.buffer[2] === 0x03 &&
    input.buffer[3] === 0x04;
  if (!hasZipMagic) {
    throw new ExcelImportError("INVALID_FILE", "errors.excelInvalidArchive");
  }
}

const ZIP_STREAM_VERIFY_CHUNK_BYTES = 64 * 1024;

interface ZipInspectionResult {
  readonly entryCount: number;
  readonly totalUncompressedBytes: number;
  readonly hasOutOfOrderWorkbookEntries: boolean;
}

function createZipBombSizeError(maxUncompressedBytes: number): ExcelImportError {
  const maxMb = Math.max(1, Math.round(maxUncompressedBytes / (1024 * 1024)));
  return new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelExpandedSizeExceeded", { maxMb });
}

/**
 * Inspects the ZIP Central Directory via `fflate` (covering EOCD comments and ZIP64 headers)
 * and verifies actual streaming decompressed byte output to neutralize both standard and
 * forged-header Zip Bombs before handing the buffer to ExcelJS. Also detects whether worksheet
 * XML precedes `workbook.xml` / `sharedStrings.xml` in ZIP order.
 */
export function inspectZipArchiveSafety(
  buffer: Buffer,
  options: { readonly maxUncompressedBytes?: number; readonly maxZipEntries?: number } = {},
): ZipInspectionResult {
  const maxUncompressedBytes =
    options.maxUncompressedBytes ?? DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES;
  const maxZipEntries = options.maxZipEntries ?? DEFAULT_MAX_IMPORT_ZIP_ENTRIES;

  if (buffer.byteLength < 22) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelArchiveIncomplete");
  }

  let declaredUncompressedBytes = 0;
  let firstWorksheetIdx = -1;
  let workbookIdx = -1;
  let sharedStringsIdx = -1;
  let entryCount = 0;

  // Phase 1: Validate Central Directory (including ZIP64) without decompressing any entry.
  try {
    unzipSync(buffer, {
      filter(entry) {
        entryCount += 1;
        if (entryCount > maxZipEntries) {
          throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelArchiveEntriesExceeded", {
            maxEntries: maxZipEntries,
          });
        }

        if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0) {
          throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelZip64Limit");
        }

        declaredUncompressedBytes += entry.originalSize;
        if (declaredUncompressedBytes > maxUncompressedBytes) {
          throw createZipBombSizeError(maxUncompressedBytes);
        }

        const idx = entryCount - 1;
        if (firstWorksheetIdx === -1 && /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name)) {
          firstWorksheetIdx = idx;
        } else if (entry.name === "xl/workbook.xml") {
          workbookIdx = idx;
        } else if (entry.name === "xl/sharedStrings.xml") {
          sharedStringsIdx = idx;
        }

        // Skip decompression here; Phase 2 enforces real streaming decompressed bytes.
        return false;
      },
    });
  } catch (error) {
    if (error instanceof ExcelImportError) {
      throw error;
    }
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelZipDirectoryUnreadable");
  }

  // Phase 2: Stream-inflate incrementally to enforce real output byte limits even when ZIP headers lie.
  let actualUncompressedBytes = 0;
  let streamedEntryCount = 0;
  const unzipper = new Unzip((file) => {
    streamedEntryCount += 1;
    if (streamedEntryCount > maxZipEntries) {
      throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelArchiveEntriesExceeded", {
        maxEntries: maxZipEntries,
      });
    }

    file.ondata = (err, chunk) => {
      if (err) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelUnzipFailed");
      }
      if (chunk) {
        actualUncompressedBytes += chunk.byteLength;
        if (actualUncompressedBytes > maxUncompressedBytes) {
          throw createZipBombSizeError(maxUncompressedBytes);
        }
      }
    };
    file.start();
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    for (let offset = 0; offset < buffer.byteLength; offset += ZIP_STREAM_VERIFY_CHUNK_BYTES) {
      const end = Math.min(offset + ZIP_STREAM_VERIFY_CHUNK_BYTES, buffer.byteLength);
      unzipper.push(buffer.subarray(offset, end), end >= buffer.byteLength);
    }
  } catch (error) {
    if (error instanceof ExcelImportError) {
      throw error;
    }
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelArchiveDamaged");
  }

  const hasOutOfOrderWorkbookEntries =
    firstWorksheetIdx !== -1 &&
    ((workbookIdx !== -1 && firstWorksheetIdx < workbookIdx) ||
      (sharedStringsIdx !== -1 && firstWorksheetIdx < sharedStringsIdx));

  return {
    entryCount,
    totalUncompressedBytes: Math.max(declaredUncompressedBytes, actualUncompressedBytes),
    hasOutOfOrderWorkbookEntries,
  };
}

function requireHeaders(headerSet: ReadonlySet<string>, options: StreamReadExcelOptions) {
  const missing = options.requiredHeaders
    .filter((req) => !headerSet.has(req))
    .map((req) => options.headerLabels?.get(req) ?? req);
  if (missing.length > 0) {
    throw new ExcelImportError("MISSING_HEADERS", "errors.excelHeadersMissing", {
      columns: missing.join(options.locale === "en-US" ? ", " : "、"),
    });
  }
}

function resolveHeaders(cells: string[], options: StreamReadExcelOptions) {
  const headers = cells.map((cell) => {
    const header = normalizeExcelHeader(cell);
    return options.headerAliases ? (options.headerAliases.get(header.toLowerCase()) ?? "") : header;
  });
  const headerSet = new Set<string>();
  for (const header of headers) {
    if (!header) continue;
    if (headerSet.has(header)) {
      throw new ExcelImportError("INVALID_HEADERS", "errors.excelHeadersDuplicate", {
        column: options.headerLabels?.get(header) ?? header,
      });
    }
    headerSet.add(header);
  }
  requireHeaders(headerSet, options);
  return headers;
}

function checkRowPosition(rowNumber: number) {
  const lastRow = MAX_IMPORT_ROW_POSITIONS + 1;
  if (rowNumber > lastRow) {
    throw new ExcelImportError("ROW_POSITION_EXCEEDED", "errors.excelRowPositionExceeded", {
      lastRow,
    });
  }
}

function createCellReader(options: StreamReadExcelOptions) {
  const maxCellChars = options.maxCellChars ?? DEFAULT_MAX_IMPORT_CELL_CHARS;
  const maxTotalChars = options.maxTotalChars ?? DEFAULT_MAX_IMPORT_TOTAL_CHARS;
  let totalChars = 0;

  return ({ number: rowNumber, values: rawValues }: ExcelJS.Row) => {
    checkRowPosition(rowNumber);
    const cells: string[] = [];
    if (!Array.isArray(rawValues)) return cells;

    // ExcelJS 的列号从 1 开始；空白和辅助列也要按未经裁剪的文本计入工作表总量。
    for (let col = 1; col < rawValues.length; col += 1) {
      const text = extractExcelCellText(rawValues[col]);
      if (text.length > maxCellChars) {
        throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelCellTextLimit", {
          row: rowNumber,
          maxChars: maxCellChars,
        });
      }
      totalChars += text.length;
      if (totalChars > maxTotalChars) {
        throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelTextLimit");
      }
      cells.push(text.trim());
    }
    return cells;
  };
}

type ReadRow = (row: ExcelJS.Row) => void;

async function streamFirstWorksheet(buffer: Buffer, onRow: ReadRow) {
  const sourceStream = Readable.from([buffer]);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(sourceStream, {
    entries: "emit",
    sharedStrings: "cache",
    worksheets: "emit",
  });

  let foundWorksheet = false;
  let abortError: ExcelImportError | null = null;
  try {
    for await (const worksheet of reader) {
      // WorkbookReader emits ZIP order, while its model lists sheets in workbook.xml order.
      // ExcelJS resolves each worksheet's numeric id through the workbook relationships.
      if (foundWorksheet || !("id" in worksheet) || worksheet.id !== reader.model.sheets[0]?.id) {
        continue;
      }
      foundWorksheet = true;

      for await (const row of worksheet) {
        try {
          onRow(row);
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
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
  }

  if (abortError) {
    throw abortError;
  }
}

async function readBufferedFirstWorksheet(buffer: Buffer, onRow: ReadRow) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
  }

  const firstSheet = workbook.worksheets[0];
  if (!firstSheet) return;
  // eachRow skips styled rows without values. lastRow is the last actual row loaded from XML.
  if (firstSheet.lastRow) checkRowPosition(firstSheet.lastRow.number);
  firstSheet.eachRow({ includeEmpty: false }, onRow);
}

/**
 * Streams rows from the first worksheet of an `.xlsx` buffer with pre-decompression Zip Bomb
 * inspection, ExcelJS `WorkbookReader` streaming, and safe handling for `.xlsx` files whose
 * ZIP central directory places `sheet1.xml` ahead of `sharedStrings.xml` / `workbook.xml`.
 */
export async function readExcelRowsStream(
  options: StreamReadExcelOptions,
): Promise<StreamReadExcelResult> {
  const { hasOutOfOrderWorkbookEntries } = inspectZipArchiveSafety(options.buffer, options);
  // ExcelJS 4.4.0's stream reader can drop trailing entries when a sheet precedes
  // shared strings or workbook metadata. Both paths require the same archive checks.
  const readSheet = hasOutOfOrderWorkbookEntries
    ? readBufferedFirstWorksheet
    : streamFirstWorksheet;
  const readCells = createCellReader(options);
  const maxRows = options.maxRows ?? DEFAULT_MAX_IMPORT_ROWS;
  let headers: string[] = [];
  const rows: ParsedExcelRow[] = [];

  await readSheet(options.buffer, (row) => {
    const rowNumber = row.number;
    const cells = readCells(row);
    if (rowNumber === 1) {
      headers = resolveHeaders(cells, options);
      return;
    }

    if (headers.length === 0) {
      requireHeaders(new Set(), options);
      throw new ExcelImportError("MISSING_HEADERS", "errors.excelHeadersRequired");
    }

    const record: Record<string, string> = {};
    for (let idx = 0; idx < headers.length; idx += 1) {
      const headerName = headers[idx];
      if (!headerName) continue;
      record[headerName] = cells[idx] ?? "";
    }

    // Helper columns still count against text limits, but never turn an empty business row into data.
    if (!Object.values(record).some(Boolean)) return;
    if (rows.length >= maxRows) {
      throw new ExcelImportError("ROW_LIMIT_EXCEEDED", "errors.excelRowsExceeded", { maxRows });
    }
    rows.push({ rowNumber, cells: record });
  });

  if (headers.length === 0) {
    requireHeaders(new Set(), options);
    throw new ExcelImportError("EMPTY_WORKBOOK", "errors.excelNoHeaders");
  }

  if (rows.length === 0) {
    throw new ExcelImportError("EMPTY_WORKBOOK", "errors.excelNoData");
  }

  return { headers, rows };
}

// Every non-empty data row is imported. Keep examples exclusively on the instructions sheet.
export async function buildExcelImportTemplateBuffer(options: {
  readonly dataSheetName: string;
  readonly columns: readonly ExcelImportColumnSpec[];
  readonly dictTranslator?: ExcelDictTranslator;
  readonly extraNotes?: readonly { readonly title: string; readonly detail: string }[];
  readonly locale?: Locale;
}): Promise<Buffer> {
  const locale = options.locale ?? DEFAULT_LOCALE;
  const t = createApiTranslator(locale);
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

  const guideSheet = workbook.addWorksheet(t("excel.instructionsSheet"), {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  guideSheet.columns = [
    { header: t("excel.column"), key: "header", width: 18 },
    { header: t("excel.required"), key: "required", width: 12 },
    { header: t("excel.description"), key: "description", width: 42 },
    { header: t("excel.allowedValues"), key: "allowedValues", width: 34 },
    { header: t("excel.example"), key: "example", width: 24 },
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
    const acceptedValues = col.dictCode ? dictTranslator.getTemplateValues(col.dictCode) : [];
    const hintParts: string[] = [];
    if (acceptedValues.length > 0) {
      hintParts.push(t("excel.valuesHint", { values: acceptedValues.join(" · ") }));
    }
    if (col.extraHint) {
      hintParts.push(col.extraHint);
    }
    const row = guideSheet.addRow({
      header: col.header,
      required: t(col.required ? "excel.requiredValue" : "excel.optionalValue"),
      description: col.description,
      allowedValues: hintParts.join(locale === "en-US" ? "; " : "；") || "-",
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
export interface StreamExcelRowBatchesOptions extends Omit<StreamReadExcelOptions, "buffer"> {
  readonly filePath: string;
  readonly batchSize?: number;
}

const DEFAULT_STREAM_IMPORT_BATCH_SIZE = 200;

/**
 * Streaming upload guard verifying the first 4 bytes are the ZIP local header (`PK\x03\x04`)
 * and enforcing `maxSizeBytes` without buffering the uploaded workbook in HTTP memory.
 */
export function createXlsxMagicGuardStream(maxSizeBytes = DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES) {
  let headerBytes = Buffer.alloc(0);
  let headerChecked = false;
  let totalBytes = 0;

  return new Transform({
    transform(chunk: Buffer | Uint8Array | string, _encoding, callback) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === "string"
          ? Buffer.from(chunk)
          : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > maxSizeBytes) {
        const maxMb = Math.max(1, Math.round(maxSizeBytes / (1024 * 1024)));
        callback(
          new ExcelImportError("FILE_TOO_LARGE", "validation.xlsxSizeLimit", {
            maxMb,
          }),
        );
        return;
      }
      if (!headerChecked) {
        const needed = 4 - headerBytes.byteLength;
        headerBytes = Buffer.concat([headerBytes, buf.subarray(0, needed)]);
        if (headerBytes.byteLength >= 4) {
          headerChecked = true;
          const hasZipMagic =
            headerBytes[0] === 0x50 &&
            headerBytes[1] === 0x4b &&
            headerBytes[2] === 0x03 &&
            headerBytes[3] === 0x04;
          if (!hasZipMagic) {
            callback(new ExcelImportError("INVALID_FILE", "errors.excelInvalidArchive"));
            return;
          }
        }
      }
      callback(null, buf);
    },
    flush(callback) {
      if (totalBytes === 0) {
        callback(new ExcelImportError("INVALID_FILE", "validation.xlsxEmpty"));
        return;
      }
      if (!headerChecked) {
        callback(new ExcelImportError("INVALID_FILE", "errors.excelInvalidArchive"));
        return;
      }
      callback();
    },
  });
}

/**
 * Streams a `.xlsx` file from disk through incremental ZIP safety inspection (entry count &
 * uncompressed byte ceiling) without materializing the entire workbook buffer in RAM.
 */
export async function inspectZipArchiveFile(
  filePath: string,
  options: { readonly maxUncompressedBytes?: number; readonly maxZipEntries?: number } = {},
): Promise<ZipInspectionResult> {
  const maxUncompressedBytes =
    options.maxUncompressedBytes ?? DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES;
  const maxZipEntries = options.maxZipEntries ?? DEFAULT_MAX_IMPORT_ZIP_ENTRIES;

  let actualUncompressedBytes = 0;
  let streamedEntryCount = 0;
  let firstWorksheetIdx = -1;
  let workbookIdx = -1;
  let sharedStringsIdx = -1;

  const unzipper = new Unzip((file) => {
    const idx = streamedEntryCount;
    streamedEntryCount += 1;
    if (streamedEntryCount > maxZipEntries) {
      throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelArchiveEntriesExceeded", {
        maxEntries: maxZipEntries,
      });
    }
    if (firstWorksheetIdx === -1 && /^xl\/worksheets\/sheet\d+\.xml$/.test(file.name)) {
      firstWorksheetIdx = idx;
    } else if (file.name === "xl/workbook.xml") {
      workbookIdx = idx;
    } else if (file.name === "xl/sharedStrings.xml") {
      sharedStringsIdx = idx;
    }

    file.ondata = (err, chunk) => {
      if (err) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelUnzipFailed");
      }
      if (chunk) {
        actualUncompressedBytes += chunk.byteLength;
        if (actualUncompressedBytes > maxUncompressedBytes) {
          throw createZipBombSizeError(maxUncompressedBytes);
        }
      }
    };
    file.start();
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  let totalCompressedBytes = 0;
  try {
    const input = createReadStream(filePath, { highWaterMark: ZIP_STREAM_VERIFY_CHUNK_BYTES });
    for await (const rawChunk of input) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalCompressedBytes += chunk.byteLength;
      unzipper.push(chunk, false);
    }
    unzipper.push(new Uint8Array(0), true);
  } catch (error) {
    if (error instanceof ExcelImportError) {
      throw error;
    }
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelArchiveDamaged");
  }

  if (totalCompressedBytes < 22 || streamedEntryCount === 0) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelArchiveIncomplete");
  }

  const hasOutOfOrderWorkbookEntries =
    firstWorksheetIdx !== -1 &&
    ((workbookIdx !== -1 && firstWorksheetIdx < workbookIdx) ||
      (sharedStringsIdx !== -1 && firstWorksheetIdx < sharedStringsIdx));

  return {
    entryCount: streamedEntryCount,
    totalUncompressedBytes: actualUncompressedBytes,
    hasOutOfOrderWorkbookEntries,
  };
}

/**
 * True streaming async generator reading `.xlsx` rows from a temporary file in bounded batches
 * (`batchSize` rows at a time) so large imports never retain the full workbook or all rows in RAM.
 */
export async function* iterateExcelRowBatchesFromFile(
  options: StreamExcelRowBatchesOptions,
): AsyncGenerator<readonly ParsedExcelRow[]> {
  const { hasOutOfOrderWorkbookEntries } = await inspectZipArchiveFile(options.filePath, options);
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_STREAM_IMPORT_BATCH_SIZE);
  const maxRows = options.maxRows ?? DEFAULT_MAX_IMPORT_ROWS;
  const dummyBufferOptions: StreamReadExcelOptions = {
    ...options,
    buffer: Buffer.alloc(0),
  };
  const readCells = createCellReader(dummyBufferOptions);

  let headers: string[] = [];
  let emittedRowCount = 0;
  let currentBatch: ParsedExcelRow[] = [];

  const handleRow = (row: ExcelJS.Row) => {
    const rowNumber = row.number;
    const cells = readCells(row);
    if (rowNumber === 1) {
      headers = resolveHeaders(cells, dummyBufferOptions);
      return;
    }
    if (headers.length === 0) {
      requireHeaders(new Set(), dummyBufferOptions);
      throw new ExcelImportError("MISSING_HEADERS", "errors.excelHeadersRequired");
    }
    const record: Record<string, string> = {};
    for (let idx = 0; idx < headers.length; idx += 1) {
      const headerName = headers[idx];
      if (!headerName) continue;
      record[headerName] = cells[idx] ?? "";
    }
    if (!Object.values(record).some(Boolean)) return;
    if (emittedRowCount >= maxRows) {
      throw new ExcelImportError("ROW_LIMIT_EXCEEDED", "errors.excelRowsExceeded", { maxRows });
    }
    emittedRowCount += 1;
    currentBatch.push({ rowNumber, cells: record });
  };

  if (hasOutOfOrderWorkbookEntries) {
    const buffer = await readFile(options.filePath);
    const { rows } = await readExcelRowsStream({ ...options, buffer });
    for (let i = 0; i < rows.length; i += batchSize) {
      yield rows.slice(i, i + batchSize);
    }
    return;
  }

  const sourceStream = createReadStream(options.filePath, {
    highWaterMark: ZIP_STREAM_VERIFY_CHUNK_BYTES,
  });
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(sourceStream, {
    entries: "emit",
    sharedStrings: "cache",
    worksheets: "emit",
  });

  let foundWorksheet = false;
  let abortError: ExcelImportError | null = null;
  try {
    for await (const worksheet of reader) {
      if (foundWorksheet || !("id" in worksheet) || worksheet.id !== reader.model.sheets[0]?.id) {
        continue;
      }
      foundWorksheet = true;

      for await (const row of worksheet) {
        try {
          handleRow(row);
        } catch (err) {
          if (err instanceof ExcelImportError) {
            abortError = err;
            sourceStream.destroy();
            break;
          }
          throw err;
        }
        if (currentBatch.length >= batchSize) {
          const flush = currentBatch;
          currentBatch = [];
          yield flush;
        }
      }
      if (abortError) break;
    }
  } catch (error) {
    if (abortError) throw abortError;
    if (error instanceof ExcelImportError) throw error;
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
  }

  if (abortError) throw abortError;
  if (currentBatch.length > 0) {
    yield currentBatch;
  }

  if (headers.length === 0) {
    requireHeaders(new Set(), dummyBufferOptions);
    throw new ExcelImportError("EMPTY_WORKBOOK", "errors.excelNoHeaders");
  }
  if (emittedRowCount === 0) {
    throw new ExcelImportError("EMPTY_WORKBOOK", "errors.excelNoData");
  }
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
