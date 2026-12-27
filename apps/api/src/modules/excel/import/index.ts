import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, DEFAULT_MAX_IMPORT_ROWS } from "@tenson/shared";
import ExcelJS from "exceljs";

import { reorderZipArchiveFileForStreaming } from "./archive-order";
import {
  inspectZipArchiveSafety,
  inspectZipArchiveFile,
  ZIP_STREAM_VERIFY_CHUNK_BYTES,
} from "./archive-safety";
import { checkRowPosition, createCellReader, resolveHeaders, requireHeaders } from "./cells";
import { ExcelImportError } from "./errors";
import type { StreamReadExcelOptions, StreamReadExcelResult, ParsedExcelRow } from "./options";

export { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, DEFAULT_MAX_IMPORT_ROWS };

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
    // Destroying the stream can raise a second error. Preserve the row validation error below.
    if (!abortError) {
      if (error instanceof ExcelImportError) throw error;
      throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
    }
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

  const tempDir = hasOutOfOrderWorkbookEntries
    ? await mkdtemp(join(tmpdir(), "tenson-import-ordered-"))
    : null;
  let sourceStream: ReturnType<typeof createReadStream> | undefined;
  let foundWorksheet = false;
  let abortError: ExcelImportError | null = null;
  try {
    let streamFilePath = options.filePath;
    if (tempDir) {
      streamFilePath = join(tempDir, "ordered.xlsx");
      await reorderZipArchiveFileForStreaming(options.filePath, streamFilePath, options);
    }
    sourceStream = createReadStream(streamFilePath, {
      highWaterMark: ZIP_STREAM_VERIFY_CHUNK_BYTES,
    });
    const reader = new ExcelJS.stream.xlsx.WorkbookReader(sourceStream, {
      entries: "emit",
      sharedStrings: "cache",
      worksheets: "emit",
    });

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
    // Reordering can fail or be cancelled before ExcelJS starts reading.
    if (!sourceStream) throw error;
    // Destroying the stream can raise a second error. Preserve the row validation error below.
    if (!abortError) {
      if (error instanceof ExcelImportError) throw error;
      throw new ExcelImportError("MALFORMED_WORKBOOK", "errors.excelMalformed");
    }
  } finally {
    sourceStream?.destroy();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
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

export {
  DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES,
  DEFAULT_MAX_IMPORT_ZIP_ENTRIES,
  DEFAULT_MAX_IMPORT_CELL_CHARS,
  DEFAULT_MAX_IMPORT_TOTAL_CHARS,
  type ExcelImportColumnSpec,
  type ParsedExcelRow,
  type StreamReadExcelOptions,
  type StreamReadExcelResult,
} from "./options";

export { type ExcelImportErrorCode, ExcelImportError } from "./errors";

export { normalizeExcelHeader, extractExcelCellText } from "./cells";

export {
  validateXlsxUploadBuffer,
  inspectZipArchiveSafety,
  createXlsxMagicGuardStream,
  inspectZipArchiveFile,
} from "./archive-safety";

export { reorderZipArchiveFileForStreaming } from "./archive-order";

export { buildExcelImportTemplateBuffer } from "./template";

export { type FailedImportRowRecord, createImportErrorReportStream } from "./error-report";
