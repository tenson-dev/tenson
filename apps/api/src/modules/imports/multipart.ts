import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";

import { ERROR_CODES } from "@tenson/shared";

import { DomainError } from "../../lib/errors";

const MAX_PART_HEADER_BYTES = 16 * 1024;
const MAX_TEXT_FIELD_BYTES = 4 * 1024;
const MAX_TEXT_FIELDS = 32;
const DEFAULT_SPILL_THRESHOLD_BYTES = 128 * 1024;

export interface StreamedImportFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  openStream: () => Readable;
  toFile: () => Promise<File>;
}

export interface ParsedStreamingImportMultipart {
  readonly fields: Map<string, string[]>;
  readonly file: StreamedImportFile;
  cleanup: () => Promise<void>;
}

export interface ParseStreamingImportMultipartOptions {
  readonly maxFileSizeBytes: number;
  readonly maxBodySizeBytes?: number;
  readonly spillThresholdBytes?: number;
}

function extractMultipartBoundary(contentType: string | null): string | null {
  if (!contentType) return null;
  const [mediaType, ...params] = contentType.split(";");
  if (!mediaType || mediaType.trim().toLowerCase() !== "multipart/form-data") {
    return null;
  }
  for (const param of params) {
    const eqIndex = param.indexOf("=");
    if (eqIndex === -1) continue;
    const key = param.slice(0, eqIndex).trim().toLowerCase();
    if (key !== "boundary") continue;
    let value = param.slice(eqIndex + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    if (value.length > 0 && value.length <= 200) {
      return value;
    }
  }
  return null;
}

function parseFormDataDisposition(header: string): {
  name: string;
  filename: string | undefined;
} {
  const segments = header.split(";");
  const dispositionType = segments[0]?.trim().toLowerCase();
  if (dispositionType !== "form-data") {
    throw DomainError.badRequest("errors.importMultipartRequired");
  }

  let name: string | undefined;
  let filename: string | undefined;
  let filenameStar: string | undefined;

  for (const segment of segments.slice(1)) {
    const eqIndex = segment.indexOf("=");
    if (eqIndex === -1) continue;
    const key = segment.slice(0, eqIndex).trim().toLowerCase();
    let value = segment.slice(eqIndex + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    if (key === "name") {
      name = value;
    } else if (key === "filename") {
      filename = value;
    } else if (key === "filename*") {
      const match = /^[^']*'[^']*'(.*)$/.exec(value);
      if (match?.[1] !== undefined) {
        try {
          filenameStar = decodeURIComponent(match[1]);
        } catch {
          filenameStar = match[1];
        }
      }
    }
  }

  if (!name) {
    throw DomainError.badRequest("errors.importMultipartRequired");
  }
  return { name, filename: filenameStar ?? filename };
}

function parsePartHeaders(rawHeaders: string): {
  name: string;
  filename: string | undefined;
  contentType: string;
} {
  let dispositionHeader: string | null = null;
  let contentType = "application/octet-stream";

  for (const line of rawHeaders.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === "content-disposition") {
      dispositionHeader = val;
    } else if (key === "content-type") {
      contentType = val;
    }
  }

  if (!dispositionHeader) {
    throw DomainError.badRequest("errors.importMultipartRequired");
  }

  const { name, filename } = parseFormDataDisposition(dispositionHeader);
  return { name, filename, contentType };
}

async function writeChunkToFile(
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

async function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await finished(stream.end(), { cleanup: true });
}

/**
 * Streams a `multipart/form-data` HTTP request body without buffering the full upload in RAM.
 * Small uploads (<= `spillThresholdBytes`) stay in a tiny buffer; larger uploads spill directly
 * to a temporary file on disk and are streamed to Object Storage on the async path.
 */
export async function parseStreamingImportMultipart(
  request: Request,
  options: ParseStreamingImportMultipartOptions,
): Promise<ParsedStreamingImportMultipart> {
  const boundary = extractMultipartBoundary(request.headers.get("content-type"));
  if (!boundary || !request.body) {
    throw DomainError.badRequest("errors.importMultipartRequired");
  }

  const spillThreshold = Math.max(
    1024,
    options.spillThresholdBytes ?? DEFAULT_SPILL_THRESHOLD_BYTES,
  );
  const firstDelimiter = Buffer.from(`--${boundary}`);
  const nextDelimiterCrlf = Buffer.from(`\r\n--${boundary}`);
  const nextDelimiterLf = Buffer.from(`\n--${boundary}`);
  const headerEndCrlf = Buffer.from("\r\n\r\n");
  const headerEndLf = Buffer.from("\n\n");

  const fields = new Map<string, string[]>();
  let totalTextFieldCount = 0;

  let tempDir: string | null = null;
  const uploadPath = (dir: string) => join(dir, "upload.xlsx");
  let activeFileStream: ReturnType<typeof createWriteStream> | null = null;
  let fileInMemoryChunks: Buffer[] = [];
  let fileInfo: { name: string; type: string; size: number } | null = null;
  let seenFileCount = 0;
  let totalBodyBytes = 0;
  let fileLimitExceeded = false;

  let currentPart:
    | { kind: "text"; name: string; chunks: Buffer[]; bytes: number }
    | { kind: "file"; name: string; filename: string; contentType: string; bytes: number }
    | null = null;

  type ParserState = "preamble" | "headers" | "body" | "after-boundary" | "done";
  let state: ParserState = "preamble";
  let buf: Buffer = Buffer.alloc(0);

  const cleanupTemp = async () => {
    if (activeFileStream) {
      // A successful write() can still have pending I/O. Drain it before removing
      // the discarded upload, preserving the original rejection on cleanup failure.
      await closeWriteStream(activeFileStream).catch(() => undefined);
      activeFileStream = null;
    }
    if (tempDir) {
      const target = tempDir;
      tempDir = null;
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
    }
  };

  const appendFileBytes = async (chunk: Buffer) => {
    if (!currentPart || currentPart.kind !== "file" || chunk.length === 0) return;
    currentPart.bytes += chunk.length;
    if (currentPart.bytes > options.maxFileSizeBytes) {
      if (!fileLimitExceeded) {
        fileLimitExceeded = true;
        fileInMemoryChunks = [];
        await cleanupTemp();
      }
      // Continue counting raw body bytes in O(1) RAM so a request exceeding the 11 MiB body
      // ceiling still reports `errors.importBodyTooLarge` instead of `validation.xlsxSizeLimit`.
      return;
    }
    if (!activeFileStream && currentPart.bytes > spillThreshold) {
      tempDir = await mkdtemp(join(tmpdir(), "tenson-upload-"));
      activeFileStream = createWriteStream(uploadPath(tempDir));
      for (const prev of fileInMemoryChunks) {
        await writeChunkToFile(activeFileStream, prev);
      }
      fileInMemoryChunks = [];
    }
    if (activeFileStream) {
      await writeChunkToFile(activeFileStream, chunk);
    } else {
      fileInMemoryChunks.push(Buffer.from(chunk));
    }
  };

  const finalizeCurrentPart = async () => {
    if (!currentPart) return;
    if (currentPart.kind === "text") {
      totalTextFieldCount += 1;
      if (totalTextFieldCount > MAX_TEXT_FIELDS) {
        throw DomainError.badRequest("errors.importMultipartRequired");
      }
      const value = Buffer.concat(currentPart.chunks).toString("utf8");
      const list = fields.get(currentPart.name) ?? [];
      list.push(value);
      fields.set(currentPart.name, list);
    } else {
      if (activeFileStream) {
        await closeWriteStream(activeFileStream);
        activeFileStream = null;
      }
      fileInfo = {
        name: currentPart.filename,
        type: currentPart.contentType,
        size: currentPart.bytes,
      };
    }
    currentPart = null;
  };

  const checkBodyLimit = (chunkBytes: number) => {
    totalBodyBytes += chunkBytes;
    if (options.maxBodySizeBytes !== undefined && totalBodyBytes > options.maxBodySizeBytes) {
      throw new DomainError(413, ERROR_CODES.VALIDATION_ERROR, "errors.importBodyTooLarge", {
        maxMb: options.maxBodySizeBytes / 1024 / 1024,
      });
    }
  };

  const reader = request.body.getReader();
  let streamDone = false;
  try {
    while (state !== "done") {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
      }
      if (value && value.byteLength > 0) {
        checkBodyLimit(value.byteLength);
        buf = buf.length === 0 ? Buffer.from(value) : Buffer.concat([buf, Buffer.from(value)]);
      }

      let progress = true;
      while (progress && state !== "done") {
        progress = false;

        if (state === "preamble") {
          const idx = buf.indexOf(firstDelimiter);
          if (idx !== -1) {
            buf = buf.subarray(idx + firstDelimiter.length);
            state = "after-boundary";
            progress = true;
          } else if (buf.length > firstDelimiter.length + 4) {
            buf = buf.subarray(buf.length - firstDelimiter.length);
          }
        } else if (state === "after-boundary") {
          if (buf.length < 2) break;
          if (buf[0] === 0x2d && buf[1] === 0x2d) {
            // Closing `--boundary--` reached; ignore any trailing epilogue bytes.
            state = "done";
            progress = true;
          } else if (buf[0] === 0x0d && buf[1] === 0x0a) {
            buf = buf.subarray(2);
            state = "headers";
            progress = true;
          } else if (buf[0] === 0x0a) {
            buf = buf.subarray(1);
            state = "headers";
            progress = true;
          } else {
            throw DomainError.badRequest("errors.importMultipartRequired");
          }
        } else if (state === "headers") {
          const crlfIdx = buf.indexOf(headerEndCrlf);
          const lfIdx = buf.indexOf(headerEndLf);
          let sepIdx = -1;
          let sepLen = 0;
          if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx <= lfIdx)) {
            sepIdx = crlfIdx;
            sepLen = 4;
          } else if (lfIdx !== -1) {
            sepIdx = lfIdx;
            sepLen = 2;
          }

          if (sepIdx === -1) {
            if (buf.length > MAX_PART_HEADER_BYTES) {
              throw DomainError.badRequest("errors.importMultipartRequired");
            }
            break;
          }

          const rawHeaders = buf.subarray(0, sepIdx).toString("utf8");
          buf = buf.subarray(sepIdx + sepLen);
          const { name, filename, contentType } = parsePartHeaders(rawHeaders);

          if (filename !== undefined) {
            seenFileCount += 1;
            if (seenFileCount > 1 || name !== "file") {
              throw DomainError.badRequest("errors.importFileRequired");
            }
            currentPart = {
              kind: "file",
              name,
              filename,
              contentType,
              bytes: 0,
            };
          } else {
            if (name === "file") {
              throw DomainError.badRequest("errors.importFileRequired");
            }
            currentPart = { kind: "text", name, chunks: [], bytes: 0 };
          }
          state = "body";
          progress = true;
        } else if (state === "body") {
          const crlfDelimIdx = buf.indexOf(nextDelimiterCrlf);
          const lfDelimIdx = buf.indexOf(nextDelimiterLf);
          let delimIdx = -1;
          let delimLen = 0;
          if (crlfDelimIdx !== -1 && (lfDelimIdx === -1 || crlfDelimIdx <= lfDelimIdx)) {
            delimIdx = crlfDelimIdx;
            delimLen = nextDelimiterCrlf.length;
          } else if (lfDelimIdx !== -1) {
            delimIdx = lfDelimIdx;
            delimLen = nextDelimiterLf.length;
          }

          if (delimIdx !== -1) {
            const payload = buf.subarray(0, delimIdx);
            if (currentPart?.kind === "file") {
              await appendFileBytes(payload);
            } else if (currentPart?.kind === "text") {
              currentPart.bytes += payload.length;
              if (currentPart.bytes > MAX_TEXT_FIELD_BYTES) {
                throw DomainError.badRequest("errors.importMultipartRequired");
              }
              currentPart.chunks.push(Buffer.from(payload));
            }
            await finalizeCurrentPart();
            buf = buf.subarray(delimIdx + delimLen);
            state = "after-boundary";
            progress = true;
          } else {
            // Keep enough trailing bytes to detect a boundary split across chunks.
            const keepTail = nextDelimiterCrlf.length;
            if (buf.length > keepTail) {
              const safeEnd = buf.length - keepTail;
              const safeChunk = buf.subarray(0, safeEnd);
              if (currentPart?.kind === "file") {
                await appendFileBytes(safeChunk);
              } else if (currentPart?.kind === "text") {
                currentPart.bytes += safeChunk.length;
                if (currentPart.bytes > MAX_TEXT_FIELD_BYTES) {
                  throw DomainError.badRequest("errors.importMultipartRequired");
                }
                currentPart.chunks.push(Buffer.from(safeChunk));
              }
              buf = buf.subarray(safeEnd);
            }
          }
        }
      }

      if (done) {
        if (state !== "done") {
          throw DomainError.badRequest("errors.importMultipartRequired");
        }
        break;
      }
    }
    // Drain any trailing epilogue bytes after `--boundary--` while still enforcing the raw
    // body ceiling, without cancelling the socket so Node HTTP/1.1 servers never reset before replying.
    while (!streamDone) {
      const { done, value } = await reader.read();
      if (value && value.byteLength > 0) {
        checkBodyLimit(value.byteLength);
      }
      if (done) streamDone = true;
    }
  } catch (error) {
    if (!streamDone) {
      await reader.cancel().catch(() => undefined);
    } else {
      reader.releaseLock();
    }
    await cleanupTemp();
    throw error;
  }

  reader.releaseLock();

  if (fileLimitExceeded) {
    await cleanupTemp();
    throw new DomainError(413, ERROR_CODES.VALIDATION_ERROR, "validation.xlsxSizeLimit", {
      maxMb: options.maxFileSizeBytes / 1024 / 1024,
    });
  }

  if (!fileInfo || seenFileCount !== 1) {
    await cleanupTemp();
    throw DomainError.badRequest("errors.importFileRequired");
  }

  const finalInfo = fileInfo;
  const finalTempPath = tempDir ? uploadPath(tempDir) : null;
  const finalInMemoryBuffer = finalTempPath ? null : Buffer.concat(fileInMemoryChunks);
  fileInMemoryChunks = [];

  return {
    fields,
    file: {
      name: finalInfo.name,
      type: finalInfo.type,
      size: finalInfo.size,
      openStream() {
        if (finalTempPath) {
          return createReadStream(finalTempPath);
        }
        return Readable.from(finalInMemoryBuffer ? [finalInMemoryBuffer] : []);
      },
      async toFile() {
        const bytes = finalTempPath
          ? await readFile(finalTempPath)
          : (finalInMemoryBuffer ?? Buffer.alloc(0));
        return new File([new Uint8Array(bytes)], finalInfo.name, { type: finalInfo.type });
      },
    },
    cleanup: cleanupTemp,
  };
}
