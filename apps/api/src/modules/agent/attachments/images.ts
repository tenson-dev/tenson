import { buffer } from "node:stream/consumers";

import type { schema } from "@workspace/db";
import type { AttachmentFacts } from "@workspace/shared";
import sharp from "sharp";

import type { ObjectStorageClient } from "../../storage";

const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_MODEL_EDGE = 2048;

export async function readImage(
  storage: ObjectStorageClient,
  file: schema.FileRow,
  signal: AbortSignal,
) {
  const stream = await storage.readObject(file.objectKey, { signal, maxBytes: file.sizeBytes + 1 });
  const bytes = await buffer(stream);
  if (bytes.length !== file.sizeBytes) throw new Error("Incomplete image");
  return bytes;
}

export function renderImage(bytes: Buffer, edge = MAX_MODEL_EDGE) {
  return sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, pages: 1, page: 0, failOn: "error" })
    .autoOrient()
    .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
    .webp()
    .toBuffer();
}

export async function inspectImage(
  bytes: Buffer,
): Promise<AttachmentFacts | "PIXEL_LIMIT" | "INVALID_IMAGE"> {
  try {
    // Read the header before decoding to distinguish the pixel limit from
    // a corrupt image. The decoder enforces the same bound independently.
    const metadata = await sharp(bytes, { limitInputPixels: false, pages: 1, page: 0 }).metadata();
    const { width, height } = metadata.autoOrient;
    if (width * height > MAX_IMAGE_PIXELS) return "PIXEL_LIMIT";
    // A syntactically valid header need not have a decodable first frame.
    // Retain only the encoded length needed to reserve the next model input.
    const image = await renderImage(bytes);
    return { kind: "image", width, height, frames: metadata.pages ?? 1, modelBytes: image.length };
  } catch {
    return "INVALID_IMAGE";
  }
}
