import {
  ChatRejected,
  threadOwner,
  type AttachmentContext,
  type AttachmentSelection,
} from "@workspace/agent/server";
import {
  type DatabaseTransaction,
  FILE_DATA_SCOPE_COLS,
  schema,
  withDataScope,
} from "@workspace/db";
import {
  agentDocumentKind,
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  type InvalidAttachment,
  type MessageAttachment,
  PERMISSIONS,
  validateUploadFileMeta,
} from "@workspace/shared";
import { and, eq, inArray, isNull, not, sql } from "drizzle-orm";

import type { ApiRuntime } from "../../../lib/runtime";
import { activeApiKeyPermissions } from "../../api-keys/service";
import { hasAttachmentReference } from "../../attachments/references";
import { lockAttachmentFiles, writeAttachmentReferences } from "../../attachments/service";
import { hasActiveUserSession } from "../../sessions/store";
import { agentDraftFilter } from "../../storage/agent-draft";
import { uploadLimits } from "../../storage/content";

const {
  sysAttachments: links,
  sysFiles: files,
  agentAttachmentDrafts: drafts,
  agentThreads: threads,
} = schema;
export const chatAttachmentField = { entityType: "agent_message", field: "attachments" } as const;
const inChat = and(
  eq(links.entityType, chatAttachmentField.entityType),
  eq(links.field, chatAttachmentField.field),
);

// Both identifiers exclude ':'. The thread half is also indexed for removal
// and cross-thread lookup without reading any transcript JSON.
export function messageRecordId(threadId: string, messageId: string) {
  return `${threadId}:${messageId}`;
}
export const referenceThread = sql<string>`split_part(${links.entityId}, ':', 1)`;

export type AttachmentIdentity = Pick<
  AttachmentContext["auth"],
  "userId" | "sessionId" | "apiKeyId"
>;
export async function currentAttachmentActor(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService">,
  identity: AttachmentIdentity,
) {
  const { userId, sessionId, apiKeyId } = identity;
  const snapshot = await runtime.authzService.getLockedSnapshot(tx, userId);
  if (!snapshot) return;
  let actor = snapshot;
  if (apiKeyId) {
    const permissions = await activeApiKeyPermissions(tx, userId, apiKeyId);
    if (!permissions) return;
    actor = {
      ...snapshot,
      isSuperAdmin: false,
      permissions: snapshot.permissions.filter((code) => permissions.includes(code)),
    };
  } else if (!sessionId || !(await hasActiveUserSession(tx, userId, sessionId))) return;
  if (
    hasPermissions(actor.permissions, actor.isSuperAdmin, [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    ])
  )
    return actor;
}

export function metadata(file: schema.FileRow): MessageAttachment {
  return {
    fileId: file.id,
    filename: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    kind: agentDocumentKind(file.mimeType),
  };
}

type Submission = AttachmentContext & AttachmentSelection;

function unavailable(fileId: number): InvalidAttachment {
  return { fileId, code: "UNAVAILABLE" };
}

export function rejectInvalid(errors: InvalidAttachment[]) {
  if (!errors.length) return;
  const status = errors.some((item) => item.code === "UNAVAILABLE")
    ? 403
    : errors.some((item) => item.code === "SCAN_PENDING")
      ? 409
      : 400;
  throw new ChatRejected(status, { invalidAttachments: errors });
}

export async function submissionFiles(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService" | "fileStorage">,
  input: Submission,
  lock: boolean,
) {
  const { attachmentIds, threadId, agentId, auth } = input;
  const actor = await currentAttachmentActor(tx, runtime, auth);
  if (!actor || !runtime.fileStorage.isConfigured)
    throw new ChatRejected(403, { invalidAttachments: attachmentIds.map(unavailable) });
  if (lock) await lockAttachmentFiles(tx, attachmentIds);
  const candidates = await tx
    .select()
    .from(files)
    .where(
      and(
        inArray(files.id, attachmentIds),
        agentDraftFilter(tx, actor, { threadId, agentId, apiKeyId: auth.apiKeyId ?? null }),
        sql`${files.expiresAt} > clock_timestamp()`,
        not(hasAttachmentReference(tx)),
      ),
    );
  const byId = new Map(candidates.map((file) => [file.id, file]));
  const invalid: InvalidAttachment[] = [];
  const limits = uploadLimits(
    FILE_BIZ_TYPES.AGENT_ATTACHMENT,
    runtime.fileStorage.maxUploadSizeBytes,
  );
  for (const fileId of attachmentIds) {
    const file = byId.get(fileId);
    if (
      !file ||
      (file.status !== FILE_STATUSES.READY && file.status !== FILE_STATUSES.PENDING_SCAN)
    ) {
      invalid.push(unavailable(fileId));
    } else if (file.status === FILE_STATUSES.PENDING_SCAN) {
      invalid.push({ fileId, code: "SCAN_PENDING" });
    } else if (file.sizeBytes > limits.maxSizeBytes) {
      invalid.push({ fileId, code: "SIZE_LIMIT" });
    } else if (
      !validateUploadFileMeta({
        fileName: file.originalName,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        ...limits,
      }).ok
    ) {
      invalid.push({ fileId, code: "UNSUPPORTED_FORMAT" });
    }
  }
  rejectInvalid(invalid);
  return attachmentIds.map((id) => byId.get(id)!);
}

export async function bindMessageFiles(
  tx: DatabaseTransaction,
  runtime: ApiRuntime,
  input: Submission,
) {
  const { threadId, messageId, attachmentIds, auth } = input;
  const rows = await submissionFiles(tx, runtime, input, true);
  const selection = attachmentIds.map((fileId, sortOrder) => ({
    ...chatAttachmentField,
    entityId: messageRecordId(threadId, messageId),
    fileId,
    sortOrder,
    linkedBy: auth.userId,
  }));
  await writeAttachmentReferences(tx, selection, new Set(attachmentIds));
  await tx.delete(drafts).where(inArray(drafts.fileId, attachmentIds));
  return rows.map(metadata);
}

export async function releaseMessageFiles(
  tx: DatabaseTransaction,
  threadId: string,
  messageIds?: string[],
) {
  const selected = and(
    inChat,
    messageIds
      ? inArray(
          links.entityId,
          messageIds.map((id) => messageRecordId(threadId, id)),
        )
      : eq(referenceThread, threadId),
  );
  const bound = await tx.selectDistinct({ id: links.fileId }).from(links).where(selected);
  if (!bound.length) return;
  const ids = bound.map((row) => row.id);
  await lockAttachmentFiles(tx, ids);
  await tx.delete(links).where(selected);
  await tx
    .update(files)
    .set({ expiresAt: new Date() })
    .where(
      and(
        inArray(files.id, ids),
        eq(files.bizType, FILE_BIZ_TYPES.AGENT_ATTACHMENT),
        not(hasAttachmentReference(tx)),
      ),
    );
}

// The page's (message, file) pairs remain authoritative. Visibility in another
// message or a candidate picker cannot substitute for the requested reference.
export async function visibleMessageFiles(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  scope: { threadId: string; agentId: string; apiKeyId?: string },
  selections: AttachmentSelection[],
) {
  const allowed = new Map<string, Map<number, schema.FileRow>>();
  if (!selections.length) return allowed;
  const records = new Map(
    selections.map((row) => [messageRecordId(scope.threadId, row.messageId), row]),
  );
  const rows = await tx
    .select({ record: links.entityId, file: files })
    .from(links)
    .innerJoin(threads, eq(threads.id, referenceThread))
    .innerJoin(files, eq(files.id, links.fileId))
    .where(
      and(
        inChat,
        eq(threads.id, scope.threadId),
        threadOwner({ agentId: scope.agentId, userId: actor.userId, apiKeyId: scope.apiKeyId }),
        inArray(links.entityId, [...records.keys()]),
        inArray(files.id, [...new Set(selections.flatMap((row) => row.attachmentIds))]),
        eq(files.status, FILE_STATUSES.READY),
        isNull(files.expiresAt),
        withDataScope(
          FILE_DATA_SCOPE_COLS,
          actor,
          eq(files.bizType, FILE_BIZ_TYPES.AGENT_ATTACHMENT),
          eq(files.createdBy, actor.userId),
        ),
      ),
    );
  for (const { record, file } of rows) {
    const requested = records.get(record)!;
    if (!requested.attachmentIds.includes(file.id)) continue;
    const entries = allowed.get(requested.messageId) ?? new Map<number, schema.FileRow>();
    entries.set(file.id, file);
    allowed.set(requested.messageId, entries);
  }
  return allowed;
}
