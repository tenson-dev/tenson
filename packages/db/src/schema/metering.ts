import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysDepartments } from "./departments";

export const usageQuotas = pgTable(
  "usage_quotas",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    scopeType: text("scope_type", { enum: ["global", "dept", "user", "agent"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    deptId: bigint("dept_id", { mode: "number" }).references(() => sysDepartments.id, {
      onDelete: "cascade",
    }),
    userId: text("user_id").references(() => sysUsers.id, { onDelete: "cascade" }),
    metricCode: text("metric_code").notNull(),
    period: text("period", { enum: ["minute", "day", "month", "monthCost"] }).notNull(),
    limit: bigint("quota_limit", { mode: "number" }).notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => sysUsers.id),
  },
  (t) => [
    unique().on(t.metricCode, t.scopeType, t.scopeId, t.period),
    check(
      "usage_quota_limit",
      sql`${t.limit} BETWEEN 1 AND 9007199254740991 AND ${t.period} IN ('minute','day','month','monthCost')`,
    ),
    check(
      "usage_quota_target",
      sql`CASE ${t.scopeType}
    WHEN 'dept' THEN ${t.deptId} IS NOT NULL AND ${t.scopeId} = ${t.deptId}::text AND ${t.userId} IS NULL
    WHEN 'user' THEN ${t.userId} IS NOT NULL AND ${t.scopeId} = ${t.userId} AND ${t.deptId} IS NULL
    WHEN 'global' THEN ${t.scopeId} = '*' AND ${t.userId} IS NULL AND ${t.deptId} IS NULL
    WHEN 'agent' THEN ${t.scopeId} <> '' AND ${t.userId} IS NULL AND ${t.deptId} IS NULL
    ELSE false END`,
    ),
  ],
);

function usageFields() {
  return {
    userId: text("user_id")
      .notNull()
      .references(() => sysUsers.id),
    deptId: bigint("dept_id", { mode: "number" }).references(() => sysDepartments.id),
    metricCode: text("metric_code").notNull(),
    quantity: bigint("quantity", { mode: "bigint" }).notNull(),
    estimatedCostMicroUsd: bigint("estimated_cost_micro_usd", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    costMicroUsd: bigint("cost_micro_usd", { mode: "bigint" }).notNull(),
  };
}

export const usageEvents = pgTable(
  "usage_events",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ...usageFields(),
    apiKeyId: text("api_key_id"),
    appId: text("app_id"),
    agentId: text("agent_id"),
    traceId: text("trace_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    rolledUpAt: timestamp("rolled_up_at", { withTimezone: true }),
  },
  (t) => [
    index("usage_events_pending_idx")
      .on(t.id)
      .where(sql`${t.rolledUpAt} IS NULL`),
  ],
);

// Keep the User dimension until after Data Scope (including SELF) has been applied.
export const usageDailyRollups = pgTable(
  "usage_daily_rollups",
  {
    day: date("day").notNull(),
    ...usageFields(),
  },
  (t) => [unique().on(t.metricCode, t.day, t.deptId, t.userId).nullsNotDistinct()],
);
