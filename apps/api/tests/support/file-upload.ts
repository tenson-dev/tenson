import type { ClientUploadFileBizType } from "@workspace/shared";
import { expect } from "vitest";

import type { PresignUploadResponseDto } from "../../src/modules/storage";
import type { TestSession } from "./harness";

export async function uploadAttachment(
  session: TestSession,
  contents: string,
  fileName = "材料.txt",
  {
    mimeType = "text/plain",
    confirm = true,
    bizType,
  }: {
    mimeType?: string;
    confirm?: boolean;
    bizType?: ClientUploadFileBizType;
  } = {},
) {
  const body = Buffer.from(contents);
  const presigned = await session.json("/api/files/presign-upload", "POST", {
    fileName,
    mimeType,
    bizType,
    sizeBytes: body.length,
  });
  expect(presigned.status).toBe(201);
  const { fileId, uploadUrl, headers } = (await presigned.json()) as PresignUploadResponseDto;
  expect((await fetch(uploadUrl, { method: "PUT", headers, body })).ok).toBe(true);
  if (confirm) {
    expect((await session.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(200);
  }
  return fileId;
}
