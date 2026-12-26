import { createReadStream } from "node:fs";
import { Transform } from "node:stream";

import { DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES, validateXlsxFileMeta } from "@tenson/shared";
import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate";

import { ExcelImportError } from "./errors";
import {
  DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES,
  DEFAULT_MAX_IMPORT_ZIP_ENTRIES,
  type StreamReadExcelOptions,
} from "./options";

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

export const ZIP_STREAM_VERIFY_CHUNK_BYTES = 64 * 1024;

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

export type ZipFileOptions = Pick<
  StreamReadExcelOptions,
  "maxUncompressedBytes" | "maxZipEntries"
> & {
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
