import {
  ChatRejected,
  threadOwner,
  type AttachmentContext,
  type AttachmentSelection,
} from "@workspace/agent/server";
import { type DatabaseTransaction, schema } from "@workspace/db";
import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  type InvalidAttachment,
  type MessageAttachment,
  AGENT_ATTACHMENT_READ_PERMISSIONS,
} from "@workspace/shared";
import { and, eq, inArray, not, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { activeApiKeyPermissions } from "../../api-keys/service";
import { readableChatFiles } from "../../attachments/chat";
import {
  chatAttachmentField,
  hasAttachmentReference,
  inChat,
  referenceThread,
} from "../../attachments/references";
import { lockAttachmentFiles, writeAttachmentReferences } from "../../attachments/service";
import { hasActiveUserSession } from "../../sessions/store";
import { agentDraftFilter } from "../../storage/agent-draft";
import { retireUnusedDerivatives } from "../../storage/derivatives";
import { fileProbes, needsProbe } from "../../storage/probes";
import { retireUnusedHandles } from "../../storage/provider-handles";
import { candidateStatus, attachmentKind } from "./candidates";

const {
  sysAttachments: links,
  sysFiles: files,
  agentAttachmentDrafts: drafts,
  agentThreads: threads,
} = schema;
// Both identifiers exclude ':'. The thread half is also indexed for removal
// and cross-thread lookup without reading any transcript JSON.
export function messageRecordId(threadId: string, messageId: string) {
  return `${threadId}:${messageId}`;
}
export type AttachmentIdentity = Pick<
  AttachmentContext["auth"],
  "userId" | "sessionId" | "apiKeyId"
>;
export async function currentAttachmentActor(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService">,
  identity: AttachmentIdentity,
) {
  const actor = await attachmentPrincipal(tx, runtime, identity);
  if (!actor) return;
  const { userId, sessionId, apiKeyId } = identity;
  if (apiKeyId || (sessionId && (await hasActiveUserSession(tx, userId, sessionId)))) return actor;
}

// A locally scheduled draft inspection can run after the uploading Session
// ended. It still requires the uploader's current permissions and Data Scope.
export async function attachmentPrincipal(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService">,
  identity: AttachmentIdentity,
) {
  const { userId, apiKeyId } = identity;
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
  }
  if (hasPermissions(actor.permissions, actor.isSuperAdmin, AGENT_ATTACHMENT_READ_PERMISSIONS))
    return actor;
}

export function metadata(file: schema.FileRow): MessageAttachment {
  return {
    fileId: file.id,
    filename: file.originalName,
    mimeType: file.mimeType,
    sizeBytes: file.sizeBytes,
    kind: attachmentKind(file.mimeType),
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
    : errors.some(
          (item) =>
            item.code === "SCAN_PENDING" ||
            item.code === "PROBE_PENDING" ||
            item.code === "PROBE_FAILED",
        )
      ? 409
      : 400;
  throw new ChatRejected(status, { invalidAttachments: errors });
}

export async function submissionFiles(
  tx: DatabaseTransaction,
  runtime: Pick<ApiRuntime, "authzService" | "fileStorage" | "enableDemoModules">,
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
        or(
          and(
            agentDraftFilter(tx, actor, { threadId, agentId, apiKeyId: auth.apiKeyId ?? null }),
            sql`${files.expiresAt} > clock_timestamp()`,
            not(hasAttachmentReference(tx)),
          ),
          readableChatFiles(
            tx,
            actor,
            { agentId, apiKeyId: auth.apiKeyId, enableDemoModules: runtime.enableDemoModules },
            attachmentIds,
          ),
        ),
      ),
    );
  const probes = await fileProbes(
    tx,
    candidates.filter((file) => needsProbe(file.mimeType)).map((file) => file.id),
  );
  const byId = new Map(candidates.map((file) => [file.id, file]));
  const invalid: InvalidAttachment[] = [];
  for (const fileId of attachmentIds) {
    const file = byId.get(fileId);
    if (
      !file ||
      (file.status !== FILE_STATUSES.READY && file.status !== FILE_STATUSES.PENDING_SCAN)
    ) {
      invalid.push(unavailable(fileId));
    } else if (file.status === FILE_STATUSES.PENDING_SCAN) {
      invalid.push({ fileId, code: "SCAN_PENDING" });
    } else {
      const code = candidateStatus(
        file,
        runtime.fileStorage.maxUploadSizeBytes,
        input.inputs ?? {},
        probes.get(fileId),
      ).reasonCode;
      if (code) invalid.push({ fileId, code });
    }
  }
  rejectInvalid(invalid);
  return { rows: attachmentIds.map((id) => byId.get(id)!), probes };
}

export async function bindMessageFiles(
  tx: DatabaseTransaction,
  runtime: ApiRuntime,
  input: Submission,
) {
  const { threadId, messageId, attachmentIds, auth } = input;
  const { rows } = await submissionFiles(tx, runtime, input, true);
  const selection = attachmentIds.map((fileId, sortOrder) => ({
    ...chatAttachmentField,
    entityId: messageRecordId(threadId, messageId),
    fileId,
    sortOrder,
    linkedBy: auth.userId,
  }));
  // Only a draft has a live deadline. Reuse must never rewrite an original or its retention.
  const firstUse = rows.filter((file) => file.expiresAt !== null).map((file) => file.id);
  await writeAttachmentReferences(tx, selection, new Set(firstUse));
  if (firstUse.length) await tx.delete(drafts).where(inArray(drafts.fileId, firstUse));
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
  await retireUnusedDerivatives(tx, ids);
  await retireUnusedHandles(tx, ids);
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
  scope: {
    threadId: string;
    agentId: string;
    apiKeyId?: string | null;
    enableDemoModules: boolean;
  },
  selections: AttachmentSelection[],
) {
  const allowed = new Map<string, Map<number, schema.FileRow>>();
  if (!selections.length) return allowed;
  const records = new Map(
    selections.map((row) => [messageRecordId(scope.threadId, row.messageId), row]),
  );
  const ids = [...new Set(selections.flatMap((row) => row.attachmentIds))];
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
        readableChatFiles(tx, actor, scope, ids),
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

// A writer locks the originals before changing references or retention. Wait for that
// transaction, read the committed sources in a fresh statement and sign under the same lock.
export async function withSigningAccess<T>(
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
