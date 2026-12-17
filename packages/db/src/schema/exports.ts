import {
  EXPORT_BIZ_TYPE_VALUES,
  EXPORT_JOB_STATUS_VALUES,
  EXPORT_JOB_STATUSES,
} from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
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
} from "drizzle-orm/pg-core";

import { sysUsers } from "./auth";
import { sysFiles } from "./files";

export const sysExportBizTypes = pgTable(
  "sys_export_biz_types",
  {
    code: text("code").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("sys_export_biz_types_code_chk", sql`char_length(btrim(${table.code})) > 0`)],
);

export const sysExportJobs = pgTable(
  "sys_export_jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    bizType: text("biz_type", { enum: EXPORT_BIZ_TYPE_VALUES })
      .notNull()
      .references(() => sysExportBizTypes.code, { onDelete: "restrict" }),
    fileName: text("file_name").notNull(),
    queryParams: jsonb("query_params").$type<Record<string, unknown>>().notNull().default({}),
    preferences: jsonb("preferences").$type<RegionalPreferences>(),
    quotaReservation: jsonb("quota_reservation").$type<{
      deptId: number;
      budgetAt: number;
      quotaIds: number[];
    }>(),
    status: text("status", { enum: EXPORT_JOB_STATUS_VALUES })
      .notNull()
      .default(EXPORT_JOB_STATUSES.PENDING),
    totalRows: integer("total_rows").notNull().default(0),
    fileId: bigint("file_id", { mode: "number" }).references(() => sysFiles.id, {
      onDelete: "set null",
    }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdBy: text("created_by")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("sys_export_jobs_biz_type_idx").on(table.bizType),
    index("sys_export_jobs_created_by_created_at_idx").on(table.createdBy, table.createdAt),
    index("sys_export_jobs_status_expires_at_idx").on(table.status, table.expiresAt),
    index("sys_export_jobs_file_id_idx").on(table.fileId),
    check("sys_export_jobs_biz_type_chk", sql`char_length(btrim(${table.bizType})) > 0`),
    check(
      "sys_export_jobs_status_chk",
      sql`${table.status} IN ('pending', 'processing', 'completed', 'failed', 'expired')`,
    ),
  ],
);

export type ExportBizTypeRow = typeof sysExportBizTypes.$inferSelect;
export type NewExportBizTypeRow = typeof sysExportBizTypes.$inferInsert;
export type ExportJobRow = typeof sysExportJobs.$inferSelect;
export type NewExportJobRow = typeof sysExportJobs.$inferInsert;
