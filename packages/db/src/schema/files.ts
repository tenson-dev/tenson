import {
  FILE_BIZ_TYPE_VALUES,
  FILE_BIZ_TYPES,
  FILE_STATUS_VALUES,
  FILE_STATUSES,
} from "@workspace/shared";
import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";

export const sysFiles = pgTable(
  "sys_files",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    objectKey: text("object_key").notNull().unique(),
    originalName: text("original_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    storageMetered: boolean("storage_metered").notNull().default(false),
    bizType: text("biz_type", { enum: FILE_BIZ_TYPE_VALUES })
      .notNull()
      .default(FILE_BIZ_TYPES.GENERAL_ATTACHMENT),
    // Legacy reports have no verifiable origin. They expire normally but cannot be signed.
    importModule: text("import_module"),
    status: text("status", { enum: FILE_STATUS_VALUES }).notNull().default(FILE_STATUSES.PENDING),
    deptId: bigint("dept_id", { mode: "number" })
      .notNull()
      .references(() => sysDepartments.id, { onDelete: "restrict" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_files_storage_metered_idx")
      .on(table.deptId, table.createdBy, table.sizeBytes)
      .where(sql`${table.storageMetered} AND ${table.status} <> 'cleaned'`),
    index("sys_files_available_by_date_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.status} = 'ready' AND ${table.expiresAt} IS NULL`),
    index("sys_files_status_expires_at_idx").on(table.status, table.expiresAt),
    index("sys_files_dept_id_idx").on(table.deptId),
    index("sys_files_created_by_idx").on(table.createdBy),
    index("sys_files_biz_type_created_at_idx").on(table.bizType, table.createdAt),
    check(
      "sys_files_biz_type_chk",
      sql`${table.bizType} IN ('general_attachment', 'agent_attachment', 'standalone', 'user_avatar', 'export_artifact', 'import_error_report', 'import_source')`,
    ),
    check(
      "sys_files_status_chk",
      sql`${table.status} IN ('pending', 'pending_scan', 'quarantined', 'ready', 'pending_cleanup', 'cleaned')`,
    ),
  ],
);

export type FileRow = typeof sysFiles.$inferSelect;
export type NewFileRow = typeof sysFiles.$inferInsert;

// A draft may precede the first message, so its target cannot require an existing thread.
// This scope disappears on first binding or retirement. It never grants access to a message.
export const agentAttachmentDrafts = pgTable("agent_attachment_drafts", {
  fileId: bigint("file_id", { mode: "number" })
    .primaryKey()
    .references(() => sysFiles.id, { onDelete: "cascade" }),
  agentId: text("agent_id").notNull(),
  threadId: text("thread_id").notNull(),
  apiKeyId: text("api_key_id"),
});
