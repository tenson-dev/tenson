import { type DbSelectable, FILE_DATA_SCOPE_COLS, schema, withDataScope } from "@tenson/db";
import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES,
  AGENT_ATTACHMENT_MIME_EXTENSIONS,
  filePreviewKind,
} from "@tenson/shared";
import { and, eq, exists, isNull, isNotNull } from "drizzle-orm";

import type { DraftPolicy, DraftScope } from "../../storage/uploads";
import { needsProbe, probeReleasedDraft } from "./probes";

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
  )!;
}

export function agentDraft(scope: AgentDraftScope): DraftScope {
  return {
    filter: (db, actor) => agentDraftFilter(db, actor, scope),
    async reserve(tx, fileId) {
      await tx.insert(drafts).values({ ...scope, fileId });
    },
  };
}

export const agentDraftPolicy = {
  limits(deploymentLimit: number) {
    return {
      maxSizeBytes: Math.min(deploymentLimit, DEFAULT_MAX_UPLOAD_FILE_SIZE_BYTES),
      allowedMimeExtensions: AGENT_ATTACHMENT_MIME_EXTENSIONS,
    };
  },
  isText: (mimeType) => filePreviewKind(mimeType) === "text",
  // Active documents can start with a comment or other text before the first tag.
  acceptsText: (text) =>
    !/<(?:!doctype\s+html|html|head|body|svg|script|iframe|object|embed|style|\?xml)\b/i.test(text),
  needsInspection: needsProbe,
  onRelease: probeReleasedDraft,
} satisfies DraftPolicy;
