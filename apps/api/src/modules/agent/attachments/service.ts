import { threadOwner } from "@workspace/agent/server";
import { type DbSelectable, schema } from "@workspace/db";
import { type AuthzSnapshot, FILE_STATUSES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import type { FileItemDto } from "../../storage";
import type { AgentDraftScope } from "../../storage/agent-draft";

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
    processingMode: "text",
  } as const;
}
