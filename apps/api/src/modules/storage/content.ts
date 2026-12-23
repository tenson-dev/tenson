import { buffer } from "node:stream/consumers";

import type { schema } from "@tenson/db";
import {
  AGENT_ATTACHMENT_MIME_EXTENSIONS,
  filePreviewKind,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  FILE_BIZ_TYPES,
  validateUploadFileMeta,
} from "@tenson/shared";
import { fileTypeFromBuffer } from "file-type";

import type { ObjectStorageClient } from "./s3";

const HEADER_BYTES = 64 * 1024;

export function uploadLimits(bizType: schema.FileRow["bizType"], deploymentLimit: number) {
  return bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT
    ? {
        maxSizeBytes: Math.min(deploymentLimit, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES),
        allowedMimeExtensions: AGENT_ATTACHMENT_MIME_EXTENSIONS,
      }
    : { maxSizeBytes: deploymentLimit };
}

export async function matchesUploadContent(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  maxSizeBytes: number,
) {
  const metadata = validateUploadFileMeta({
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    ...uploadLimits(file.bizType, maxSizeBytes),
  });
  if (!metadata.ok) return false;

  const bytes = await buffer(await storage.readObject(file.objectKey, { maxBytes: HEADER_BYTES }));
  if (bytes.length !== Math.min(HEADER_BYTES, file.sizeBytes)) return false;
  const detected = await fileTypeFromBuffer(bytes);
  // Legacy Office formats share the same Compound File Binary signature.
  if (detected?.ext === "cfb") return [".doc", ".xls", ".ppt"].includes(metadata.extension);
  if (detected) return detected.mime === file.mimeType;

  // Text and CSV have no fixed signature. A range may end midway through a UTF-8 character.
  const chatText =
    file.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT && filePreviewKind(file.mimeType) === "text";
  if (
    !chatText &&
    file.mimeType !== "text/markdown" &&
    file.mimeType !== "text/plain" &&
    file.mimeType !== "text/csv"
  )
    return false;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: file.sizeBytes > bytes.length,
    });
  } catch {
    return false;
  }
  // Active documents can start with a comment or other text before the first tag.
  if (
    file.bizType === FILE_BIZ_TYPES.AGENT_ATTACHMENT &&
    /<(?:!doctype\s+html|html|head|body|svg|script|iframe|object|embed|style|\?xml)\b/i.test(text)
  )
    return false;
  return !text.includes("\0") && !/^\s*<(?:!doctype\s+html|html|svg|script|\?xml)\b/i.test(text);
}

export async function readMedia(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  signal: AbortSignal,
) {
  const stream = await storage.readObject(file.objectKey, { signal, maxBytes: file.sizeBytes + 1 });
  const bytes = await buffer(stream);
  if (bytes.length !== file.sizeBytes) throw new Error("Incomplete attachment");
  return bytes;
}
