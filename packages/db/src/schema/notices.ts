import { NOTICE_STATUS_VALUES, NOTICE_TYPE_VALUES } from "@workspace/shared";
import { bigint, index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

import { user } from "./auth";

export const sysNotices = pgTable(
  "sys_notices",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    title: text("title").notNull(),
    noticeType: text("notice_type", { enum: NOTICE_TYPE_VALUES }).notNull().default("notice"),
    content: text("content").notNull().default(""),
    status: text("status", { enum: NOTICE_STATUS_VALUES }).notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("sys_notices_status_published_at_idx").on(table.status, table.publishedAt)],
);

export const sysNoticeReads = pgTable(
  "sys_notice_reads",
  {
    noticeId: bigint("notice_id", { mode: "number" })
      .notNull()
      .references(() => sysNotices.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.noticeId, table.userId] }),
    index("sys_notice_reads_user_id_idx").on(table.userId),
  ],
);

export type NoticeRow = typeof sysNotices.$inferSelect;
export type NewNoticeRow = typeof sysNotices.$inferInsert;
export type NoticeReadRow = typeof sysNoticeReads.$inferSelect;
