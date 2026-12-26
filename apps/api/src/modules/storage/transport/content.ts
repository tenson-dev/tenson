import { buffer } from "node:stream/consumers";

import type { schema } from "@tenson/db";
import { validateUploadFileMeta } from "@tenson/shared";
import { fileTypeFromBuffer } from "file-type";

import type { DraftPolicy } from "../uploads";
import type { ObjectStorageClient } from "./s3";

const HEADER_BYTES = 64 * 1024;

export function uploadLimits(deploymentLimit: number, policy?: DraftPolicy) {
  return policy ? policy.limits(deploymentLimit) : { maxSizeBytes: deploymentLimit };
}

export async function matchesUploadContent(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  maxSizeBytes: number,
  policy?: DraftPolicy,
) {
  const metadata = validateUploadFileMeta({
    fileName: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    ...uploadLimits(maxSizeBytes, policy),
  });
  if (!metadata.ok) return false;

  const bytes = await buffer(await storage.readObject(file.objectKey, { maxBytes: HEADER_BYTES }));
  if (bytes.length !== Math.min(HEADER_BYTES, file.sizeBytes)) return false;
  const detected = await fileTypeFromBuffer(bytes);
  // Legacy Office formats share the same Compound File Binary signature.
  if (detected?.ext === "cfb") return [".doc", ".xls", ".ppt"].includes(metadata.extension);
  if (detected) return detected.mime === file.mimeType;

  // Text and CSV have no fixed signature. A range may end midway through a UTF-8 character.
  if (
    !policy?.isText(file.mimeType) &&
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
  if (policy && !policy.acceptsText(text)) return false;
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
