import { createWriteStream } from "node:fs";
import { open, stat, unlink } from "node:fs/promises";

import { type ZipFileOptions, inspectZipArchiveFile } from "./archive-safety";
import { ExcelImportError } from "./errors";
import { DEFAULT_MAX_IMPORT_ZIP_ENTRIES, DEFAULT_MAX_IMPORT_UNCOMPRESSED_BYTES } from "./options";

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
