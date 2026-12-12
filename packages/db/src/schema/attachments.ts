import { bigint, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";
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
    index("sys_attachments_file_id_idx").on(table.fileId),
  ],
);

export const attachmentExamples = pgTable("example_attachment_records", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  recordNo: text("record_no").notNull().unique(),
  deptId: bigint("dept_id", { mode: "number" })
    .notNull()
    .references(() => sysDepartments.id, { onDelete: "restrict" }),
  createdBy: text("created_by")
    .notNull()
    .references(() => sysUsers.id, { onDelete: "restrict" }),
});
