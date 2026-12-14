import { buffer } from "node:stream/consumers";

import type { schema } from "@workspace/db";
import { validateUploadFileMeta } from "@workspace/shared";
import { fileTypeFromBuffer } from "file-type";

import type { ObjectStorageClient } from "./s3";

const HEADER_BYTES = 64 * 1024;

export async function matchesUploadContent(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  maxSizeBytes: number,
) {
  const metadata = validateUploadFileMeta({
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    maxSizeBytes,
  });
  if (!metadata.ok) return false;

  const bytes = await buffer(await storage.readObject(file.objectKey, { maxBytes: HEADER_BYTES }));
  if (bytes.length !== Math.min(HEADER_BYTES, file.sizeBytes)) return false;
  const detected = await fileTypeFromBuffer(bytes);
  // Legacy Office formats share the same Compound File Binary signature.
  if (detected?.ext === "cfb") return [".doc", ".xls", ".ppt"].includes(metadata.extension);
  if (detected) return detected.mime === file.mimeType;

  // Text and CSV have no fixed signature. A range may end midway through a UTF-8 character.
  if (file.mimeType !== "text/plain" && file.mimeType !== "text/csv") return false;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: file.sizeBytes > bytes.length,
    });
  } catch {
    return false;
  }
  return !text.includes("\0") && !/^\s*<(?:!doctype\s+html|html|svg|script|\?xml)\b/i.test(text);
}
