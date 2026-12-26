import { threadOwner } from "@tenson/agent/server";
import { type DbClient, FILE_DATA_SCOPE_COLS, schema, withDataScope } from "@tenson/db";
import {
  type AuthzSnapshot,
  FILE_BIZ_TYPES,
  FILE_SELECTION_PERMISSIONS,
  FILE_STATUSES,
  hasPermissions,
} from "@tenson/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { attachmentRegistry } from "../../../lib/runtime/attachments";
import { visibleAttachmentReferences } from "../../attachments/references";
import { inChat, referenceThread } from "./links";

const { sysFiles: files, sysAttachments: links, agentThreads: threads, agentRuns: runs } = schema;

type SourceScope = { agentId: string; apiKeyId?: string | null; enableDemoModules: boolean };

// Chat and download Permissions are required at entry. Each branch independently proves
// authority over the original. A chat reference never substitutes for a readable record.
export function readableChatFiles(
  db: DbClient,
  actor: AuthzSnapshot,
  scope: SourceScope,
  fileIds?: number[],
) {
  const canList = hasPermissions(actor.permissions, actor.isSuperAdmin, FILE_SELECTION_PERMISSIONS);
  const requested = fileIds && inArray(files.id, fileIds);
  const standalone = db
    .select({ id: files.id })
    .from(files)
    .where(
      canList
        ? withDataScope(
            FILE_DATA_SCOPE_COLS,
            actor,
            requested,
            eq(files.bizType, FILE_BIZ_TYPES.STANDALONE),
          )
        : sql`false`,
    );
  const visible = visibleAttachmentReferences(
    attachmentRegistry,
    db,
    actor,
    scope.enableDemoModules,
    fileIds,
  );
  const business = db
    .select({ id: files.id })
    .from(files)
    .innerJoin(visible, eq(visible.fileId, files.id))
    .where(and(requested, eq(files.bizType, FILE_BIZ_TYPES.GENERAL_ATTACHMENT)));
  const history = db
    .select({ id: files.id })
    .from(files)
    .innerJoin(links, and(inChat, eq(links.fileId, files.id)))
    .innerJoin(threads, eq(threads.id, referenceThread))
    .innerJoin(
      runs,
      and(
        eq(runs.threadId, threads.id),
        // Output references belong to the tool result, including on turns
        // with no uploaded files (and thus no submission receipt).
        or(
          eq(runs.submittedMessageId, sql`split_part(${links.entityId}, ':', 2)`),
          sql`${runs.sandboxExecutions} @> jsonb_build_array(jsonb_build_object('outputFileIds',jsonb_build_array(${files.id})))`,
        ),
      ),
    )
    .where(
      withDataScope(
        FILE_DATA_SCOPE_COLS,
        actor,
        requested,
        eq(files.bizType, FILE_BIZ_TYPES.AGENT_ATTACHMENT),
        threadOwner({ userId: actor.userId, agentId: scope.agentId, apiKeyId: scope.apiKeyId }),
      ),
    );
  const sources = standalone.unionAll(business).unionAll(history).as("chat_sources");
  const authorized = db.selectDistinct({ id: sources.id }).from(sources);
  return and(
    eq(files.status, FILE_STATUSES.READY),
    isNull(files.expiresAt),
    inArray(files.id, authorized),
  );
}
