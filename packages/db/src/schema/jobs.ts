import {
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPE_VALUES,
  SCHEDULED_JOB_STATUS_VALUES,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { sql } from "drizzle-orm";
import {
  bigint,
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

export const sysJobs = pgTable(
  "sys_jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    jobGroup: text("job_group").notNull().default(DEFAULT_JOB_GROUP),
    handlerKey: text("handler_key").notNull(),
    builtinKey: text("builtin_key"),
    cronExpression: text("cron_expression").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    status: text("status", { enum: SCHEDULED_JOB_STATUS_VALUES })
      .notNull()
      .default(SCHEDULED_JOB_STATUSES.ENABLED),
    retryAttempts: integer("retry_attempts").notNull().default(DEFAULT_JOB_RETRY_ATTEMPTS),
    timeoutMs: integer("timeout_ms"),
    remark: text("remark"),
    createdBy: text("created_by").references(() => sysUsers.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_jobs_group_name_uidx").on(table.jobGroup, table.name),
    uniqueIndex("sys_jobs_builtin_key_uidx").on(table.builtinKey),
    index("sys_jobs_status_idx").on(table.status),
    index("sys_jobs_handler_key_idx").on(table.handlerKey),
    index("sys_jobs_created_by_idx").on(table.createdBy),
    check("sys_jobs_status_chk", sql`${table.status} IN ('enabled', 'paused')`),
  ],
);

export type ScheduledJobRow = typeof sysJobs.$inferSelect;
export type NewScheduledJobRow = typeof sysJobs.$inferInsert;

export const sysJobLogs = pgTable(
  "sys_job_logs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    jobId: bigint("job_id", { mode: "number" })
      .notNull()
      .references(() => sysJobs.id, { onDelete: "cascade" }),
    handlerKey: text("handler_key").notNull(),
    triggerType: text("trigger_type", { enum: JOB_TRIGGER_TYPE_VALUES }).notNull(),
    status: text("status", { enum: JOB_LOG_STATUS_VALUES }).notNull(),
    durationMs: integer("duration_ms"),
    resultSummary: text("result_summary"),
    errorStack: text("error_stack"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("sys_job_logs_job_id_started_at_idx").on(table.jobId, table.startedAt),
    index("sys_job_logs_status_started_at_idx").on(table.status, table.startedAt),
    check("sys_job_logs_trigger_type_chk", sql`${table.triggerType} IN ('SCHEDULED', 'MANUAL')`),
    check(
      "sys_job_logs_status_chk",
      sql`${table.status} IN ('pending', 'running', 'success', 'failed')`,
    ),
  ],
);

export type JobLogRow = typeof sysJobLogs.$inferSelect;
export type NewJobLogRow = typeof sysJobLogs.$inferInsert;
