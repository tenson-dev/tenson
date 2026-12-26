import { type DbSelectable, schema } from "@tenson/db";
import { and, eq, exists, sql } from "drizzle-orm";

const { sysAttachments: links } = schema;

export const chatAttachmentField = { entityType: "agent_message", field: "attachments" } as const;
export const inChat = and(
  eq(links.entityType, chatAttachmentField.entityType),
  eq(links.field, chatAttachmentField.field),
)!;
export const referenceThread = sql<string>`split_part(${links.entityId}, ':', 1)`;

export function hasChatReference(
  db: DbSelectable,
  fileId: typeof schema.sysFiles.id | typeof schema.agentAttachmentDerivatives.fileId,
) {
  return exists(
    db
      .select({ id: links.fileId })
      .from(links)
      .where(and(inChat, eq(links.fileId, fileId))),
  );
}
