import { expect } from "vitest";

import type { PresignUploadResponseDto } from "../../src/modules/storage";
import type { TestSession } from "./harness";

export function agentAttachmentPath(threadId: string) {
  return `/api/agents/copilot/threads/${threadId}/attachments`;
}

export async function uploadAgentDraft(
  session: TestSession,
  threadId: string,
  content: string | Uint8Array,
  fileName = "材料.txt",
  mimeType = "text/plain",
) {
  const body = Buffer.from(content);
  const base = agentAttachmentPath(threadId);
  const presign = await session.json(`${base}/presign-upload`, "POST", {
    fileName,
    mimeType,
    sizeBytes: body.length,
  });
  expect(presign.status).toBe(201);
  const signed = (await presign.json()) as PresignUploadResponseDto;
  const { fileId, uploadUrl, headers } = signed;
  expect((await fetch(uploadUrl, { method: "PUT", headers, body })).ok).toBe(true);
  return {
    ...signed,
    confirm: () => session.json(`${base}/${fileId}/confirm`, "POST"),
    status: () => session.request(`${base}/${fileId}/upload-status`),
  };
}
