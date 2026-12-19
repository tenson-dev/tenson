import {
  threadOwner,
  type AttachmentInputs,
  type AttachmentSelection,
} from "@workspace/agent/server";
import { type DbSelectable, schema } from "@workspace/db";
import { type AuthzSnapshot, DEFAULT_PRESIGNED_URL_TTL_SECONDS } from "@workspace/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { readableChatFiles } from "../../attachments/chat";
import type { FileItemDto } from "../../storage";
import type { AgentDraftScope } from "../../storage/agent-draft";
import { fileProbes, needsProbe } from "../../storage/probes";
import { candidateStatus } from "./candidates";
import { imageViews } from "./derivatives";
import { type AttachmentIdentity, withSigningAccess, visibleMessageFiles } from "./references";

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

export async function attachmentUploadStatus(
  runtime: ApiRuntime,
  file: FileItemDto,
  inputs: AttachmentInputs,
) {
  const probe = needsProbe(file.mimeType)
    ? (await fileProbes(runtime.db, [file.id])).get(file.id)
    : undefined;
  return candidateStatus(file, runtime.fileStorage.maxUploadSizeBytes, inputs, probe, file.status);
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

export async function signPreviews(
  runtime: ApiRuntime,
  identity: AttachmentIdentity,
  scope: AgentDraftScope,
  selection: AttachmentSelection & { original?: boolean },
  signal: AbortSignal,
) {
  if (selection.original) {
    const signed = await signMessageFiles(runtime, identity, scope, selection);
    return signed.map(({ fileId, downloadUrl: previewUrl, expiresAt }) => ({
      fileId,
      previewUrl,
      expiresAt,
    }));
  }
  const selections = [selection];
  const initial = await withSigningAccess(runtime, identity, selection.attachmentIds, (tx, actor) =>
    visibleMessageFiles(
      tx,
      actor,
      { ...scope, enableDemoModules: runtime.enableDemoModules },
      selections,
    ),
  );
  if (!initial.has(selection.messageId))
    throw DomainError.forbidden("errors.attachmentUnavailable");
  const views = await imageViews(
    runtime,
    { ...scope, auth: identity, selections },
    initial,
    signal,
    (file) => signOriginal(runtime, file),
  );
  const signed = selection.attachmentIds.flatMap((fileId) => {
    const item = views.get(selection.messageId)?.get(fileId);
    if (!item?.previewUrl || !item.expiresAt) return [];
    return [{ fileId, previewUrl: item.previewUrl, expiresAt: item.expiresAt }];
  });
  if (!signed.length) throw DomainError.forbidden("errors.attachmentUnavailable");
  return signed;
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
