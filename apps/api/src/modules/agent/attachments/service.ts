import { threadOwner, type AttachmentSelection } from "@workspace/agent/server";
import { type DatabaseTransaction, type DbSelectable, schema } from "@workspace/db";
import {
  agentDocumentKind,
  type AuthzSnapshot,
  FILE_STATUSES,
  DEFAULT_PRESIGNED_URL_TTL_SECONDS,
} from "@workspace/shared";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { readableChatFiles } from "../../attachments/chat";
import type { FileItemDto } from "../../storage";
import type { AgentDraftScope } from "../../storage/agent-draft";
import { type AttachmentIdentity, currentAttachmentActor, visibleMessageFiles } from "./references";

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

// A writer locks the originals before changing references or retention. Wait for that
// transaction, read the committed sources in a fresh statement and sign under the same lock.
async function withSigningAccess<T>(
  runtime: ApiRuntime,
  identity: AttachmentIdentity,
  ids: number[],
  issue: (tx: DatabaseTransaction, actor: AuthzSnapshot) => Promise<T>,
) {
  return runtime.db.transaction(async (tx) => {
    const actor = await currentAttachmentActor(tx, runtime, identity);
    if (!actor) throw DomainError.forbidden("errors.attachmentUnavailable");
    const files = schema.sysFiles;
    await tx
      .select({ id: files.id })
      .from(files)
      .where(inArray(files.id, ids))
      .orderBy(files.id)
      .for("share");
    return issue(tx, actor);
  });
}

export function signMessageFiles(
  runtime: ApiRuntime,
  identity: AttachmentIdentity,
  scope: AgentDraftScope,
  selection: AttachmentSelection,
) {
  return withSigningAccess(runtime, identity, selection.attachmentIds, async (tx, actor) => {
    const visible = await visibleMessageFiles(
      tx,
      actor,
      { ...scope, enableDemoModules: runtime.enableDemoModules },
      [selection],
    );
    const rows = visible.get(selection.messageId);
    if (rows?.size !== selection.attachmentIds.length)
      throw DomainError.forbidden("errors.attachmentUnavailable");
    return Promise.all(selection.attachmentIds.map((id) => signOriginal(runtime, rows.get(id)!)));
  });
}

export function previewCandidate(
  runtime: ApiRuntime,
  identity: AttachmentIdentity,
  scope: AgentDraftScope,
  fileId: number,
) {
  return withSigningAccess(runtime, identity, [fileId], async (tx, actor) => {
    const [file] = await tx
      .select()
      .from(schema.sysFiles)
      .where(
        and(
          eq(schema.sysFiles.id, fileId),
          readableChatFiles(tx, actor, { ...scope, enableDemoModules: runtime.enableDemoModules }, [
            fileId,
          ]),
        ),
      );
    if (!file) throw DomainError.forbidden("errors.attachmentUnavailable");
    const { downloadUrl: previewUrl } = await signOriginal(runtime, file);
    return { previewUrl };
  });
}

async function signOriginal(runtime: ApiRuntime, file: schema.FileRow) {
  const expiresInSeconds = DEFAULT_PRESIGNED_URL_TTL_SECONDS;
  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  const { id: fileId, originalName: fileName, objectKey: key, mimeType, sizeBytes } = file;
  const downloadUrl = await runtime.objectStorage.createPresignedDownloadUrl({
    key,
    fileName,
    contentType: mimeType,
    expiresInSeconds,
  });
  return { fileId, fileName, mimeType, sizeBytes, downloadUrl, expiresInSeconds, expiresAt };
}
