import { NOTIFICATION_SEVERITIES } from "@tenson/shared";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";

export const sysNotifications = pgTable(
  "sys_notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "cascade" }),
    topicKey: text("topic_key").notNull(),
    eventType: text("event_type").notNull(),
    severity: text("severity", { enum: NOTIFICATION_SEVERITIES }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    actionUrl: text("action_url"),
    dedupeKey: text("dedupe_key"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sys_notifications_user_read_created_idx").on(t.userId, t.readAt, t.createdAt.desc()),
    index("sys_notifications_user_topic_created_idx").on(t.userId, t.topicKey, t.createdAt.desc()),
    index("sys_notifications_created_idx").on(t.createdAt),
    check(
      "sys_notifications_severity_chk",
      sql`${t.severity} IN ('info', 'warning', 'error', 'critical')`,
    ),
  ],
);

const deliveryStatuses = [
  "pending",
  "deferred",
  "delivering",
  "delivered",
  "failed",
  "dead_letter",
  "cancelled",
  "skipped_preference",
  "skipped_quiet_hours",
  "skipped_degraded",
  "skipped_no_destination",
] as const;

export const sysNotificationDeliveries = pgTable(
  "sys_notification_deliveries",
  {
    id: text("id").primaryKey(),
    notificationId: text("notification_id").references(() => sysNotifications.id, {
      onDelete: "set null",
    }),
    eventType: text("event_type").notNull(),
    topicKey: text("topic_key").notNull(),
    channel: text("channel").notNull(),
    recipientUserId: text("recipient_user_id").references(() => sysUsers.id, {
      onDelete: "set null",
    }),
    destinationMasked: text("destination_masked"),
    status: text("status", { enum: deliveryStatuses }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    errorSummary: text("error_summary"),
    cancellationKey: text("cancellation_key"),
    dedupeKey: text("dedupe_key"),
    payloadEncrypted: text("payload_encrypted"),
    replayedFromId: text("replayed_from_id").references(
      (): AnyPgColumn => sysNotificationDeliveries.id,
      { onDelete: "set null" },
    ),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sys_notification_deliveries_cancellation_idx").on(t.cancellationKey, t.status),
    index("sys_notification_deliveries_status_created_idx").on(t.status, t.createdAt.desc()),
    index("sys_notification_deliveries_recipient_created_idx").on(
      t.recipientUserId,
      t.createdAt.desc(),
    ),
    index("sys_notification_deliveries_notification_idx").on(t.notificationId),
    uniqueIndex("sys_notification_deliveries_active_replay_uidx")
      .on(t.replayedFromId)
      .where(
        sql`${t.replayedFromId} IS NOT NULL AND ${t.status} IN ('pending','deferred','delivering','failed','delivered')`,
      ),
    check(
      "sys_notification_deliveries_status_chk",
      sql`${t.status} IN ('pending','deferred','delivering','delivered','failed','dead_letter','cancelled','skipped_preference','skipped_quiet_hours','skipped_degraded','skipped_no_destination')`,
    ),
  ],
);

export const sysUserNotificationPreferences = pgTable("sys_user_notification_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => sysUsers.id, { onDelete: "cascade" }),
  channelOverrides: jsonb("channel_overrides").$type<Record<string, boolean>>().notNull(),
  topicOverrides: jsonb("topic_overrides")
    .$type<Record<string, Record<string, boolean>>>()
    .notNull(),
  quietHoursEnabled: boolean("quiet_hours_enabled").notNull(),
  quietHoursStart: text("quiet_hours_start").notNull(),
  quietHoursEnd: text("quiet_hours_end").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
