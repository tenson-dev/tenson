import { threadOwner, type AttachmentSelection } from "@workspace/agent/server";
import { type DbSelectable, schema } from "@workspace/db";
import {
  agentDocumentKind,
  type AuthzSnapshot,
  FILE_STATUSES,
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
} from "@workspace/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import type { FileItemDto } from "../../storage";
import type { AgentDraftScope } from "../../storage/agent-draft";
import { visibleMessageFiles } from "./references";

const newThreadId = z.uuidv4();

// Existing threads may have a persisted non-UUID identifier. Never create a conversation
// merely to validate a target for a draft or a candidate query.
export async function requireAttachmentThread(
  db: DbSelectable,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
) {
  const threads = schema.agentThreads;
  const [thread] = await db
    .select({ owned: threadOwner({ ...actor, agentId: scope.agentId, apiKeyId: scope.apiKeyId }) })
    .from(threads)
    .where(eq(threads.id, scope.threadId));
  if (thread && !thread.owned) throw DomainError.forbidden("errors.forbidden");
  if (!thread && !newThreadId.safeParse(scope.threadId).success) {
    throw DomainError.badRequest("errors.invalidInput");
  }
}

export function attachmentUploadStatus(file: FileItemDto) {
  return {
    fileId: file.id,
    fileStatus: file.status,
    probeStatus: "not_required",
    canSend: file.status === FILE_STATUSES.READY,
    reasonCode: file.status === FILE_STATUSES.PENDING_SCAN ? "SCAN_PENDING" : null,
    processingMode: agentDocumentKind(file.mimeType),
  } as const;
}

export async function signMessageFiles(
  runtime: ApiRuntime,
  actor: AuthzSnapshot,
  scope: AgentDraftScope,
  selection: AttachmentSelection,
) {
  const visible = await runtime.db.transaction((tx) =>
    visibleMessageFiles(tx, actor, { ...scope, apiKeyId: scope.apiKeyId ?? undefined }, [
      selection,
    ]),
  );
  const rows = visible.get(selection.messageId);
  if (rows?.size !== selection.attachmentIds.length)
    throw DomainError.forbidden("errors.attachmentUnavailable");
  const expiresInSeconds = DEFAULT_PRESIGNED_URL_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  return Promise.all(
    selection.attachmentIds.map(async (fileId) => {
      const { originalName: fileName, objectKey: key, mimeType, sizeBytes } = rows.get(fileId)!;
      const downloadUrl = await runtime.objectStorage.createPresignedDownloadUrl({
        key,
        fileName,
        contentType: mimeType,
        expiresInSeconds,
      });
      return { fileId, fileName, mimeType, sizeBytes, downloadUrl, expiresInSeconds, expiresAt };
    }),
  );
}
