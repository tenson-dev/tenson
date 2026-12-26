import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const sysWebhookSubscriptions = pgTable(
  "sys_webhook_subscriptions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    events: text("events").array().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    secretEncrypted: text("secret_encrypted").notNull(),
    secretPrefix: text("secret_prefix").notNull(),
    timeoutMs: integer("timeout_ms").notNull().default(10_000),
    maxAttempts: integer("max_attempts").notNull().default(5),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    createdBy: text("created_by").references(() => sysUsers.id, { onDelete: "set null" }),
    updatedBy: text("updated_by").references(() => sysUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_webhook_subscriptions_enabled_idx").on(table.enabled),
    check(
      "sys_webhook_subscriptions_timeout_ms_chk",
      sql`${table.timeoutMs} >= 1000 AND ${table.timeoutMs} <= 30000`,
    ),
    check(
      "sys_webhook_subscriptions_max_attempts_chk",
      sql`${table.maxAttempts} >= 1 AND ${table.maxAttempts} <= 10`,
    ),
    check(
      "sys_webhook_subscriptions_consecutive_failures_chk",
      sql`${table.consecutiveFailures} >= 0`,
    ),
  ],
);

export const sysWebhookDeliveries = pgTable(
  "sys_webhook_deliveries",
  {
    id: text("id").primaryKey(),
    subscriptionId: bigint("subscription_id", { mode: "number" })
      .notNull()
      .references(() => sysWebhookSubscriptions.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    eventId: text("event_id").notNull(),
    targetUrl: text("target_url").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lastStatusCode: integer("last_status_code"),
    lastError: text("last_error"),
    responseExcerpt: text("response_excerpt"),
    durationMs: integer("duration_ms"),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    replayedFromId: text("replayed_from_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sys_webhook_deliveries_subscription_created_idx").on(
      table.subscriptionId,
      table.createdAt,
    ),
    index("sys_webhook_deliveries_status_created_idx").on(table.status, table.createdAt),
    index("sys_webhook_deliveries_event_type_idx").on(table.eventType),
    index("sys_webhook_deliveries_replay_status_idx")
      .on(table.replayedFromId, table.status)
      .where(sql`${table.replayedFromId} is not null`),
    check(
      "sys_webhook_deliveries_status_chk",
      sql`${table.status} IN ('pending', 'delivering', 'succeeded', 'failed', 'dead_letter')`,
    ),
    check("sys_webhook_deliveries_attempt_count_chk", sql`${table.attemptCount} >= 0`),
    check("sys_webhook_deliveries_max_attempts_chk", sql`${table.maxAttempts} >= 1`),
  ],
);

export type WebhookSubscriptionRow = typeof sysWebhookSubscriptions.$inferSelect;
export type NewWebhookSubscriptionRow = typeof sysWebhookSubscriptions.$inferInsert;
export type WebhookDeliveryRow = typeof sysWebhookDeliveries.$inferSelect;
export type NewWebhookDeliveryRow = typeof sysWebhookDeliveries.$inferInsert;
