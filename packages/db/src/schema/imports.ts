import {
  IMPORT_CONFLICT_POLICIES,
  IMPORT_JOB_PHASES,
  IMPORT_JOB_STATUS_VALUES,
  IMPORT_JOB_STATUSES,
  type ImportRowError,
} from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { sql } from "drizzle-orm";
import {
  bigint,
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
import { sysDepartments } from "./departments";
import { sysFiles } from "./files";

export const sysImportJobs = pgTable(
  "sys_import_jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    module: text("module").notNull(),
    fileName: text("file_name").notNull(),
    policy: text("policy", { enum: IMPORT_CONFLICT_POLICIES }).notNull().default("error"),
    preferences: jsonb("preferences").$type<RegionalPreferences>().notNull(),
    status: text("status", { enum: IMPORT_JOB_STATUS_VALUES })
      .notNull()
      .default(IMPORT_JOB_STATUSES.PENDING),
    phase: text("phase", { enum: IMPORT_JOB_PHASES }),
    totalRows: integer("total_rows").notNull().default(0),
    processedRows: integer("processed_rows").notNull().default(0),
    createdCount: integer("created_count").notNull().default(0),
    updatedCount: integer("updated_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    failedRowCount: integer("failed_row_count").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    inlineErrors: jsonb("inline_errors").$type<ImportRowError[]>().notNull().default([]),
    errorsTruncated: boolean("errors_truncated").notNull().default(false),
    sourceFileId: bigint("source_file_id", { mode: "number" }).references(() => sysFiles.id, {
      onDelete: "set null",
    }),
    errorReportFileId: bigint("error_report_file_id", { mode: "number" }).references(
      () => sysFiles.id,
      {
        onDelete: "set null",
      },
    ),
    errorReportUploadFailed: boolean("error_report_upload_failed").notNull().default(false),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    deptId: bigint("dept_id", { mode: "number" })
      .notNull()
      .references(() => sysDepartments.id, { onDelete: "restrict" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => sysUsers.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("sys_import_jobs_created_by_created_at_idx").on(table.createdBy, table.createdAt),
    index("sys_import_jobs_module_status_idx").on(table.module, table.status),
    index("sys_import_jobs_dept_id_idx").on(table.deptId),
    index("sys_import_jobs_source_file_id_idx").on(table.sourceFileId),
    index("sys_import_jobs_error_report_file_id_idx").on(table.errorReportFileId),
    check("sys_import_jobs_module_chk", sql`char_length(btrim(${table.module})) > 0`),
    check("sys_import_jobs_policy_chk", sql`${table.policy} IN ('error', 'skip', 'update')`),
    check(
      "sys_import_jobs_status_chk",
      sql`${table.status} IN ('pending', 'processing', 'completed', 'validation_failed', 'failed')`,
    ),
    check(
      "sys_import_jobs_phase_chk",
      sql`${table.phase} IS NULL OR ${table.phase} IN ('validating', 'committing')`,
    ),
  ],
);

export type ImportJobRow = typeof sysImportJobs.$inferSelect;
export type NewImportJobRow = typeof sysImportJobs.$inferInsert;
