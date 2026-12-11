import { type Database, schema } from "@workspace/db";
import {
  JOB_LOG_STATUSES,
  LOG_CLEANUP_BATCH_SIZE,
  LOG_CLEANUP_MAX_DELETE_PER_TABLE,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { logRetentionDaysSettings } from "@workspace/shared/settings";
import { and, inArray, lte } from "drizzle-orm";
import { z } from "zod";

import { truncateText } from "../../lib/async-utils";
import { createApiTranslator } from "../../lib/i18n";
import type { SettingsReader } from "../settings/reader";

const MS_PER_DAY = 86_400_000;

export const cleanupExpiredLogsPayloadSchema = z.strictObject({
  dryRun: z.boolean().default(false),
  auditRetentionDays: logRetentionDaysSettings.audit.schema.optional(),
  loginRetentionDays: logRetentionDaysSettings.login.schema.optional(),
  jobRetentionDays: logRetentionDaysSettings.job.schema.optional(),
  batchSize: z
    .number()
    .int()
    .min(LOG_CLEANUP_BATCH_SIZE.min)
    .max(LOG_CLEANUP_BATCH_SIZE.max)
    .optional(),
  maxDeletePerTable: z
    .number()
    .int()
    .min(LOG_CLEANUP_MAX_DELETE_PER_TABLE.min)
    .max(LOG_CLEANUP_MAX_DELETE_PER_TABLE.max)
    .optional(),
});

const LOG_TABLES = [
  {
    label: "jobLogs.logCleanup.audit",
    table: schema.sysAuditLogs,
    timestamp: schema.sysAuditLogs.createdAt,
    setting: logRetentionDaysSettings.audit,
    override: "auditRetentionDays",
  },
  {
    label: "jobLogs.logCleanup.login",
    table: schema.sysLoginLogs,
    timestamp: schema.sysLoginLogs.createdAt,
    setting: logRetentionDaysSettings.login,
    override: "loginRetentionDays",
  },
  {
    label: "jobLogs.logCleanup.job",
    table: schema.sysJobLogs,
    timestamp: schema.sysJobLogs.startedAt,
    setting: logRetentionDaysSettings.job,
    override: "jobRetentionDays",
  },
] as const;

export async function executeExpiredLogsCleanup({
  db,
  settings,
  locale,
  payload,
  signal,
  registerTimeoutSummary,
}: {
  db: Database;
  settings: SettingsReader;
  locale: Locale;
  payload: z.output<typeof cleanupExpiredLogsPayloadSchema>;
  signal: AbortSignal;
  registerTimeoutSummary: (formatProgress: () => string) => void;
}): Promise<{ summary: string }> {
  const {
    dryRun,
    batchSize = LOG_CLEANUP_BATCH_SIZE.defaultValue,
    maxDeletePerTable = LOG_CLEANUP_MAX_DELETE_PER_TABLE.defaultValue,
  } = payload;
  const now = Date.now();
  const t = createApiTranslator(locale);
  const mode = dryRun ? "[dryRun] " : "";
  const tables = LOG_TABLES.map((target) => ({
    ...target,
    policy: t("jobLogs.logCleanup.unknownRetention"),
    outcome: t("jobLogs.logCleanup.pending"),
    scanned: 0,
    deleted: 0,
  }));
  const formatSummary = (title: string) =>
    [
      `${mode}${title}`,
      ...tables.map(({ label, policy, scanned, deleted, outcome }) =>
        t("jobLogs.logCleanup.tableSummary", {
          label: t(label),
          policy,
          scanned,
          deleted,
          outcome,
        }),
      ),
    ].join("\n");
  registerTimeoutSummary(() => formatSummary(t("jobLogs.logCleanup.timeoutProgress")));
  let failed = false;

  for (const progress of tables) {
    signal.throwIfAborted();
    progress.outcome = t("jobLogs.logCleanup.processing");
    const { table, timestamp, setting, override } = progress;
    try {
      const overrideDays = payload[override];
      const retention =
        overrideDays === undefined
          ? await settings.resolve(setting)
          : { value: overrideDays, source: "payload" as const };
      signal.throwIfAborted();
      if (retention.source === "invalid") {
        failed = true;
        progress.policy = t("jobLogs.logCleanup.invalidRetention", { key: setting.key });
        progress.outcome = t("jobLogs.logCleanup.skipped");
        continue;
      }

      progress.policy = t("jobLogs.logCleanup.retention", {
        days: retention.value,
        source: retention.source,
      });
      if (retention.value === 0) {
        progress.outcome = t("jobLogs.logCleanup.keepForever");
        continue;
      }

      const expired = lte(timestamp, new Date(now - retention.value * MS_PER_DAY));
      const eligible =
        table === schema.sysJobLogs
          ? and(expired, inArray(table.status, [JOB_LOG_STATUSES.SUCCESS, JOB_LOG_STATUSES.FAILED]))
          : expired;

      if (dryRun) {
        progress.scanned = await db.$count(table, eligible);
      } else {
        while (progress.deleted < maxDeletePerTable) {
          signal.throwIfAborted();
          const limit = Math.min(batchSize, maxDeletePerTable - progress.deleted);
          // Lock candidates in primary key order so a concurrent run cannot consume the same batch.
          const batch = db
            .select({ id: table.id })
            .from(table)
            .where(eligible)
            .orderBy(table.id)
            .limit(limit)
            .for("update");
          const result = await db.delete(table).where(inArray(table.id, batch));
          const deletedThisBatch = result.rowCount ?? 0;
          progress.deleted += deletedThisBatch;
          progress.scanned = progress.deleted;
          if (deletedThisBatch < limit) break;
        }
      }
      progress.outcome =
        progress.deleted === maxDeletePerTable
          ? t("jobLogs.logCleanup.truncated")
          : t("jobLogs.logCleanup.processed");
    } catch (error) {
      signal.throwIfAborted();
      failed = true;
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const { text } = truncateText(cause instanceof Error ? cause.message : String(cause), 500);
      progress.outcome = t("jobLogs.logCleanup.tableFailed", { error: text });
    }
  }

  signal.throwIfAborted();
  const summary = formatSummary(
    t(failed ? "jobLogs.logCleanup.failed" : "jobLogs.logCleanup.completed"),
  );
  if (failed) throw new Error(summary);
  return { summary };
}
