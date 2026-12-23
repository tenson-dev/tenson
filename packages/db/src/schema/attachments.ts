import { sql } from "drizzle-orm";
import { bigint, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysFiles } from "./files";

export const sysAttachments = pgTable(
  "sys_attachments",
  {
    fileId: bigint("file_id", { mode: "number" })
      .notNull()
      .references(() => sysFiles.id, { onDelete: "restrict" }),
    entityType: text("entity_type").notNull(),
    // Business records may use numeric IDs or text keys. Only their own module resolves them.
    entityId: text("entity_id").notNull(),
    field: text("field").notNull(),
    sortOrder: integer("sort_order").notNull(),
    linkedBy: text("linked_by")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.entityType, table.entityId, table.field, table.fileId],
      name: "sys_attachments_pk",
    }),
    index("sys_attachments_agent_thread_idx")
      .on(sql`split_part(${table.entityId}, ':', 1)`)
      .where(sql`${table.entityType} = 'agent_message'`),
    index("sys_attachments_file_id_idx").on(table.fileId),
    index("sys_attachments_linked_by_idx").on(table.linkedBy),
  ],
);
