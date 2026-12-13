import { sql } from "drizzle-orm";
import { bigint, check, index, inet, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const sysLoginLogs = pgTable(
  "sys_login_logs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    username: text("username").notNull(),
    userId: text("user_id").references(() => sysUsers.id, { onDelete: "set null" }),
    status: text("status", { enum: ["success", "failure"] }).notNull(),
    failReason: text("fail_reason"),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_login_logs_created_at_idx").on(table.createdAt),
    index("sys_login_logs_username_idx").on(table.username),
    index("sys_login_logs_username_created_at_idx").on(table.username, table.createdAt),
    index("sys_login_logs_user_id_idx").on(table.userId),
    index("sys_login_logs_user_id_created_at_idx").on(table.userId, table.createdAt),
    check("sys_login_logs_status_chk", sql`${table.status} IN ('success', 'failure')`),
  ],
);

export type LoginLogRow = typeof sysLoginLogs.$inferSelect;
export type NewLoginLogRow = typeof sysLoginLogs.$inferInsert;
