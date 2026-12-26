import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";

import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  DEFAULT_MAX_IMPORT_ROWS,
  MAX_IMPORT_ROW_POSITIONS,
  type MessageParams,
  validateXlsxFileMeta,
} from "@tenson/shared";
import {
  DEFAULT_LOCALE,
  DEFAULT_REGIONAL_PREFERENCES,
  type Locale,
  type RegionalPreferences,
} from "@tenson/shared/i18n";
import ExcelJS from "exceljs";
import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate";

import { type ErrorMessageKey, localizeError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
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
      // UnzipInflate catches exceptions raised by ondata and invokes the
      // callback again with that error. Preserve a real expansion violation.
      if (err instanceof ExcelImportError) throw err;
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

type ZipFileOptions = Pick<StreamReadExcelOptions, "maxUncompressedBytes" | "maxZipEntries"> & {
  readonly signal?: AbortSignal;
};

/**
 * Streams a `.xlsx` file from disk through incremental ZIP safety inspection (entry count &
 * uncompressed byte ceiling) without materializing the entire workbook buffer in RAM.
 */
export async function inspectZipArchiveFile(
  filePath: string,
  options: ZipFileOptions = {},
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
      // UnzipInflate catches exceptions raised by ondata and invokes the
      // callback again with that error. Preserve a real expansion violation.
      if (err instanceof ExcelImportError) throw err;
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
      options.signal?.throwIfAborted();
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      totalCompressedBytes += chunk.byteLength;
      unzipper.push(chunk, false);
    }
    unzipper.push(new Uint8Array(0), true);
  } catch (error) {
    options.signal?.throwIfAborted();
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

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_COPY_CHUNK_BYTES = 64 * 1024;

interface ZipCentralEntry {
  readonly nameBytes: Buffer;
  readonly extraBytes: Buffer;
  readonly commentBytes: Buffer;
  readonly name: string;
  readonly versionMadeBy: number;
  readonly versionNeeded: number;
  readonly generalPurposeBitFlag: number;
  readonly compressionMethod: number;
  readonly lastModTime: number;
  readonly lastModDate: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly internalAttrs: number;
  readonly externalAttrs: number;
  readonly localHeaderOffset: number;
  readonly dataOffset: number;
  readonly originalIndex: number;
}

function zipStreamingPriority(entryName: string): number {
  const normalized = entryName.toLowerCase();
  if (normalized === "[content_types].xml" || normalized === "_rels/.rels") return 0;
  if (normalized === "xl/workbook.xml" || normalized === "xl/_rels/workbook.xml.rels") return 1;
  if (normalized === "xl/styles.xml" || normalized === "xl/sharedstrings.xml") return 2;
  if (normalized.startsWith("xl/worksheets/")) return 4;
  return 3;
}

async function writeBufferToStream(
  stream: ReturnType<typeof createWriteStream>,
  chunk: Buffer,
): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      stream.off("drain", onDrain);
      stream.off("error", onError);
    };
    stream.once("drain", onDrain);
    stream.once("error", onError);
  });
}

/**
 * Reorders ZIP entries on disk in bounded chunks so ExcelJS's streaming
 * `WorkbookReader` always sees `workbook.xml`, `styles.xml`, and `sharedStrings.xml`
 * before the worksheets. Verify actual expansion again after rewriting the local headers.
 */
export async function reorderZipArchiveFileForStreaming(
  sourcePath: string,
  targetPath: string,
  {
    maxZipEntries = DEFAULT_MAX_IMPORT_ZIP_ENTRIES,
    maxUncompressedBytes = DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES,
    signal,
  }: ZipFileOptions = {},
): Promise<void> {
  signal?.throwIfAborted();
  const fileStat = await stat(sourcePath);
  if (fileStat.size < 22) {
    throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
  }

  const fd = await open(sourcePath, "r");
  try {
    const tailLen = Math.min(fileStat.size, 65_557);
    const tailStart = fileStat.size - tailLen;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    await fd.read(tailBuf, 0, tailLen, tailStart);

    let eocdOffsetInTail = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
        const commentLen = tailBuf.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tailLen) {
          eocdOffsetInTail = i;
          break;
        }
      }
    }
    if (eocdOffsetInTail === -1) {
      throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
    }

    const totalEntries = tailBuf.readUInt16LE(eocdOffsetInTail + 10);
    if (totalEntries > maxZipEntries) {
      throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelArchiveEntriesExceeded", {
        maxEntries: maxZipEntries,
      });
    }
    const cdSize = tailBuf.readUInt32LE(eocdOffsetInTail + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdOffsetInTail + 16);
    if (
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff ||
      cdOffset + cdSize > fileStat.size
    ) {
      throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);
    await fd.read(cdBuf, 0, cdSize, cdOffset);

    const entries: ZipCentralEntry[] = [];
    const localHeaderProbe = Buffer.allocUnsafe(30);
    let totalCompressed = 0;
    let totalUncompressed = 0;
    let cursor = 0;
    for (let index = 0; index < totalEntries; index += 1) {
      signal?.throwIfAborted();
      if (cursor + 46 > cdSize || cdBuf.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      }
      const versionMadeBy = cdBuf.readUInt16LE(cursor + 4);
      const versionNeeded = cdBuf.readUInt16LE(cursor + 6);
      const generalPurposeBitFlag = cdBuf.readUInt16LE(cursor + 8);
      const compressionMethod = cdBuf.readUInt16LE(cursor + 10);
      const lastModTime = cdBuf.readUInt16LE(cursor + 12);
      const lastModDate = cdBuf.readUInt16LE(cursor + 14);
      const crc32 = cdBuf.readUInt32LE(cursor + 16);
      const compressedSize = cdBuf.readUInt32LE(cursor + 20);
      const uncompressedSize = cdBuf.readUInt32LE(cursor + 24);
      const nameLen = cdBuf.readUInt16LE(cursor + 28);
      const extraLen = cdBuf.readUInt16LE(cursor + 30);
      const commentLen = cdBuf.readUInt16LE(cursor + 32);
      const internalAttrs = cdBuf.readUInt16LE(cursor + 36);
      const externalAttrs = cdBuf.readUInt32LE(cursor + 38);
      const localHeaderOffset = cdBuf.readUInt32LE(cursor + 42);

      totalCompressed += compressedSize;
      totalUncompressed += uncompressedSize;
      if (totalCompressed > fileStat.size || totalUncompressed > maxUncompressedBytes) {
        throw new ExcelImportError("ZIP_BOMB_LIMIT", "errors.excelArchiveTooLarge");
      }

      if (localHeaderOffset + 30 > cdOffset) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      }
      await fd.read(localHeaderProbe, 0, 30, localHeaderOffset);
      if (localHeaderProbe.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      }
      const localNameLen = localHeaderProbe.readUInt16LE(26);
      const localExtraLen = localHeaderProbe.readUInt16LE(28);
      const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
      if (dataOffset + compressedSize > cdOffset) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      }

      const nameStart = cursor + 46;
      const extraStart = nameStart + nameLen;
      const commentStart = extraStart + extraLen;
      const nextCursor = commentStart + commentLen;
      if (nextCursor > cdSize) {
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      }

      const nameBytes = Buffer.from(cdBuf.subarray(nameStart, extraStart));
      const extraBytes = Buffer.from(cdBuf.subarray(extraStart, commentStart));
      const commentBytes = Buffer.from(cdBuf.subarray(commentStart, nextCursor));

      entries.push({
        nameBytes,
        extraBytes,
        commentBytes,
        name: nameBytes.toString("utf8"),
        versionMadeBy,
        versionNeeded,
        generalPurposeBitFlag,
        compressionMethod,
        lastModTime,
        lastModDate,
        crc32,
        compressedSize,
        uncompressedSize,
        internalAttrs,
        externalAttrs,
        localHeaderOffset,
        dataOffset,
        originalIndex: index,
      });
      cursor = nextCursor;
    }

    // Central Directory order is independent of physical order. Each source range
    // must be copied at most once, including its local header.
    let previousEnd = 0;
    for (const entry of entries.toSorted((a, b) => a.localHeaderOffset - b.localHeaderOffset)) {
      if (entry.localHeaderOffset < previousEnd)
        throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
      previousEnd = entry.dataOffset + entry.compressedSize;
    }

    entries.sort((a, b) => {
      const diff = zipStreamingPriority(a.name) - zipStreamingPriority(b.name);
      return diff !== 0 ? diff : a.originalIndex - b.originalIndex;
    });

    const out = createWriteStream(targetPath, { highWaterMark: ZIP_COPY_CHUNK_BYTES });
    const copyBuf = Buffer.allocUnsafe(ZIP_COPY_CHUNK_BYTES);
    const newCentralRecords: Buffer[] = [];
    let writeOffset = 0;

    try {
      for (const entry of entries) {
        signal?.throwIfAborted();
        // Clear bit 3 (data descriptor) since we write exact CRC/sizes in the local header.
        const flags = entry.generalPurposeBitFlag & ~0x0008;
        const newLocalHeader = Buffer.allocUnsafe(30);
        newLocalHeader.writeUInt32LE(ZIP_LOCAL_SIGNATURE, 0);
        newLocalHeader.writeUInt16LE(entry.versionNeeded, 4);
        newLocalHeader.writeUInt16LE(flags, 6);
        newLocalHeader.writeUInt16LE(entry.compressionMethod, 8);
        newLocalHeader.writeUInt16LE(entry.lastModTime, 10);
        newLocalHeader.writeUInt16LE(entry.lastModDate, 12);
        newLocalHeader.writeUInt32LE(entry.crc32, 14);
        newLocalHeader.writeUInt32LE(entry.compressedSize, 18);
        newLocalHeader.writeUInt32LE(entry.uncompressedSize, 22);
        newLocalHeader.writeUInt16LE(entry.nameBytes.length, 26);
        newLocalHeader.writeUInt16LE(0, 28);

        const newLocalOffset = writeOffset;
        await writeBufferToStream(out, newLocalHeader);
        await writeBufferToStream(out, entry.nameBytes);
        writeOffset += 30 + entry.nameBytes.length;

        let remaining = entry.compressedSize;
        let readPos = entry.dataOffset;
        while (remaining > 0) {
          signal?.throwIfAborted();
          const toRead = Math.min(remaining, ZIP_COPY_CHUNK_BYTES);
          const { bytesRead } = await fd.read(copyBuf, 0, toRead, readPos);
          if (bytesRead <= 0) {
            throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
          }
          await writeBufferToStream(out, Buffer.from(copyBuf.subarray(0, bytesRead)));
          remaining -= bytesRead;
          readPos += bytesRead;
          writeOffset += bytesRead;
        }

        const cdRec = Buffer.allocUnsafe(
          46 + entry.nameBytes.length + entry.extraBytes.length + entry.commentBytes.length,
        );
        cdRec.writeUInt32LE(ZIP_CD_SIGNATURE, 0);
        cdRec.writeUInt16LE(entry.versionMadeBy, 4);
        cdRec.writeUInt16LE(entry.versionNeeded, 6);
        cdRec.writeUInt16LE(flags, 8);
        cdRec.writeUInt16LE(entry.compressionMethod, 10);
        cdRec.writeUInt16LE(entry.lastModTime, 12);
        cdRec.writeUInt16LE(entry.lastModDate, 14);
        cdRec.writeUInt32LE(entry.crc32, 16);
        cdRec.writeUInt32LE(entry.compressedSize, 20);
        cdRec.writeUInt32LE(entry.uncompressedSize, 24);
        cdRec.writeUInt16LE(entry.nameBytes.length, 28);
        cdRec.writeUInt16LE(entry.extraBytes.length, 30);
        cdRec.writeUInt16LE(entry.commentBytes.length, 32);
        cdRec.writeUInt16LE(0, 34);
        cdRec.writeUInt16LE(entry.internalAttrs, 36);
        cdRec.writeUInt32LE(entry.externalAttrs, 38);
        cdRec.writeUInt32LE(newLocalOffset, 42);
        entry.nameBytes.copy(cdRec, 46);
        entry.extraBytes.copy(cdRec, 46 + entry.nameBytes.length);
        entry.commentBytes.copy(cdRec, 46 + entry.nameBytes.length + entry.extraBytes.length);
        newCentralRecords.push(cdRec);
      }

      const newCdOffset = writeOffset;
      let newCdSize = 0;
      for (const rec of newCentralRecords) {
        signal?.throwIfAborted();
        await writeBufferToStream(out, rec);
        newCdSize += rec.length;
      }

      const eocd = Buffer.allocUnsafe(22);
      eocd.writeUInt32LE(ZIP_EOCD_SIGNATURE, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(newCdSize, 12);
      eocd.writeUInt32LE(newCdOffset, 16);
      eocd.writeUInt16LE(0, 20);
      await writeBufferToStream(out, eocd);

      await new Promise<void>((resolve, reject) => {
        out.once("error", reject);
        out.end(() => resolve());
      });
      await inspectZipArchiveFile(targetPath, { maxZipEntries, maxUncompressedBytes, signal });
    } catch (error) {
      out.destroy();
      await unlink(targetPath).catch(() => undefined);
      throw error;
    }
  } finally {
    await fd.close();
  }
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

  let reorderedTempPath: string | null = null;
  let streamFilePath = options.filePath;
  if (hasOutOfOrderWorkbookEntries) {
    reorderedTempPath = join(tmpdir(), `tenson-import-ordered-${randomUUID()}.xlsx`);
    await reorderZipArchiveFileForStreaming(options.filePath, reorderedTempPath, options);
    streamFilePath = reorderedTempPath;
  }

  const sourceStream = createReadStream(streamFilePath, {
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
  } finally {
    sourceStream.destroy();
    if (reorderedTempPath) {
      await unlink(reorderedTempPath).catch(() => undefined);
    }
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
