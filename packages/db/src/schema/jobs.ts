import {
  DEFAULT_JOB_GROUP,
  DEFAULT_JOB_RETRY_ATTEMPTS,
  SCHEDULED_JOB_STATUS_VALUES,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { user } from "./auth";

export const sysJobs = pgTable(
  "sys_jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    jobGroup: text("job_group").notNull().default(DEFAULT_JOB_GROUP),
    handlerKey: text("handler_key").notNull(),
    cronExpression: text("cron_expression").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown> | null>(),
    status: text("status", { enum: SCHEDULED_JOB_STATUS_VALUES })
      .notNull()
      .default(SCHEDULED_JOB_STATUSES.ENABLED),
    retryAttempts: integer("retry_attempts").notNull().default(DEFAULT_JOB_RETRY_ATTEMPTS),
    timeoutMs: integer("timeout_ms"),
    remark: text("remark"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sys_jobs_group_name_uidx").on(table.jobGroup, table.name),
    index("sys_jobs_status_idx").on(table.status),
    index("sys_jobs_handler_key_idx").on(table.handlerKey),
  ],
);

export type ScheduledJobRow = typeof sysJobs.$inferSelect;
export type NewScheduledJobRow = typeof sysJobs.$inferInsert;
