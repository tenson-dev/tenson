import {
  EMPTY_RICH_TEXT_DOC,
  NOTICE_STATUS_VALUES,
  NOTICE_TYPE_VALUES,
  type RichTextDoc,
} from "@tenson/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const sysNotices = pgTable(
  "sys_notices",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    actionUrl: text("action_url"),
    title: text("title").notNull(),
    // Null denotes a broadcast. Targeted publications never enter the broadcast management flow.
    recipientUserIds: text("recipient_user_ids").array(),
    noticeType: text("notice_type", { enum: NOTICE_TYPE_VALUES }).notNull().default("notice"),
    content: jsonb("content").$type<RichTextDoc>().notNull().default(EMPTY_RICH_TEXT_DOC),
    status: text("status", { enum: NOTICE_STATUS_VALUES }).notNull().default("draft"),
    publicationNumber: integer("publication_number").notNull().default(0),
    publishedBy: text("published_by").references(() => sysUsers.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    revokedBy: text("revoked_by").references(() => sysUsers.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: text("created_by").references(() => sysUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_notices_status_published_at_idx").on(table.status, table.publishedAt),
    index("sys_notices_published_by_idx").on(table.publishedBy),
    index("sys_notices_revoked_by_idx").on(table.revokedBy),
    index("sys_notices_created_by_idx").on(table.createdBy),
    index("sys_notices_updated_at_idx").on(table.updatedAt),
    check("sys_notices_notice_type_chk", sql`${table.noticeType} IN ('notice', 'announcement')`),
    check("sys_notices_status_chk", sql`${table.status} IN ('draft', 'published', 'revoked')`),
  ],
);

export const sysNoticeReads = pgTable(
  "sys_notice_reads",
  {
    noticeId: bigint("notice_id", { mode: "number" })
      .notNull()
      .references(() => sysNotices.id, { onDelete: "cascade" }),
    publicationNumber: integer("publication_number").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    readAt: timestamp("read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.noticeId, table.publicationNumber, table.userId] }),
    index("sys_notice_reads_user_id_idx").on(table.userId),
  ],
);

export type NoticeRow = typeof sysNotices.$inferSelect;
export type NewNoticeRow = typeof sysNotices.$inferInsert;
export type NoticeReadRow = typeof sysNoticeReads.$inferSelect;
