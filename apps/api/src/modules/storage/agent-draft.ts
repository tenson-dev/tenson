import { type DbSelectable, FILE_DATA_SCOPE_COLS, schema, withDataScope } from "@workspace/db";
import { type AuthzSnapshot, FILE_BIZ_TYPES } from "@workspace/shared";
import { and, eq, exists, isNull, isNotNull } from "drizzle-orm";

const { sysFiles: files, agentAttachmentDrafts: drafts } = schema;

export type AgentDraftScope = Omit<typeof drafts.$inferSelect, "fileId">;

// Data Scope alone is insufficient even for a Super Admin. A Session and an API Key
// belonging to one User must never be able to claim each other's unfinished uploads.
export function agentDraftFilter(db: DbSelectable, actor: AuthzSnapshot, scope: AgentDraftScope) {
  return withDataScope(
    FILE_DATA_SCOPE_COLS,
    actor,
    eq(files.bizType, FILE_BIZ_TYPES.AGENT_ATTACHMENT),
    eq(files.createdBy, actor.userId),
    isNotNull(files.expiresAt),
    exists(
      db
        .select({ id: drafts.fileId })
        .from(drafts)
        .where(
          and(
            eq(drafts.fileId, files.id),
            eq(drafts.agentId, scope.agentId),
            eq(drafts.threadId, scope.threadId),
            scope.apiKeyId === null ? isNull(drafts.apiKeyId) : eq(drafts.apiKeyId, scope.apiKeyId),
          ),
        ),
    ),
  );
}
