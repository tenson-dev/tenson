import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  uniqueIndex,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export interface AuditLogPayload {
  request?: unknown;
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
}

export const sysAuditLogs = pgTable(
  "sys_audit_logs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    actorType: text("actor_type", { enum: ["user", "agent"] })
      .notNull()
      .default("user"),
    interruptId: text("interrupt_id"),
    userId: text("user_id").references(() => sysUsers.id, { onDelete: "set null" }),
    impersonatedBy: text("impersonated_by").references(() => sysUsers.id, { onDelete: "set null" }),
    sessionId: text("session_id"),
    apiKeyId: text("api_key_id"),
    action: text("action").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    durationMs: integer("duration_ms").notNull(),
    statusCode: integer("status_code").notNull(),
    payload: jsonb("payload").$type<AuditLogPayload | null>(),
    ip: text("ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("sys_audit_logs_actor_type_check", sql`${table.actorType} IN ('user', 'agent')`),
    uniqueIndex("sys_audit_logs_interrupt_id_idx")
      .on(table.interruptId)
      .where(sql`${table.interruptId} IS NOT NULL`),
    index("sys_audit_logs_created_at_idx").on(table.createdAt),
    index("sys_audit_logs_user_id_idx").on(table.userId),
    index("sys_audit_logs_user_id_created_at_idx").on(table.userId, table.createdAt),
    index("sys_audit_logs_action_idx").on(table.action),
    index("sys_audit_logs_action_created_at_idx").on(table.action, table.createdAt),
    index("sys_audit_logs_session_id_idx")
      .on(table.sessionId)
      .where(sql`${table.sessionId} IS NOT NULL`),
    index("sys_audit_logs_impersonated_by_idx")
      .on(table.impersonatedBy)
      .where(sql`${table.impersonatedBy} IS NOT NULL`),
  ],
);

export type AuditLogRow = typeof sysAuditLogs.$inferSelect;
export type NewAuditLogRow = typeof sysAuditLogs.$inferInsert;
