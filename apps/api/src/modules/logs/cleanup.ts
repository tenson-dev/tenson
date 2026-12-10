import { type Database, schema } from "@workspace/db";
import {
  JOB_LOG_STATUSES,
  LOG_CLEANUP_BATCH_SIZE,
  LOG_CLEANUP_MAX_DELETE_PER_TABLE,
  LOG_RETENTION_CONFIGS,
  LOG_RETENTION_DAYS_RANGE,
} from "@workspace/shared";
import { and, inArray, lte } from "drizzle-orm";
import { z } from "zod";

import { truncateText } from "../../lib/async-utils";
import type { ConfigRuntimeReader, ResolvedIntConfig } from "../configs/service";

const MS_PER_DAY = 86_400_000;
const retentionDaysSchema = z
  .number()
  .int()
  .min(LOG_RETENTION_DAYS_RANGE.min)
  .max(LOG_RETENTION_DAYS_RANGE.max)
  .optional();

export const cleanupExpiredLogsPayloadSchema = z.strictObject({
  dryRun: z.boolean().default(false),
  auditRetentionDays: retentionDaysSchema,
  loginRetentionDays: retentionDaysSchema,
  jobRetentionDays: retentionDaysSchema,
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
    label: "操作审计日志",
    table: schema.sysAuditLogs,
    timestamp: schema.sysAuditLogs.createdAt,
    config: LOG_RETENTION_CONFIGS.audit,
    override: "auditRetentionDays",
  },
  {
    label: "登录日志",
    table: schema.sysLoginLogs,
    timestamp: schema.sysLoginLogs.createdAt,
    config: LOG_RETENTION_CONFIGS.login,
    override: "loginRetentionDays",
  },
  {
    label: "任务日志",
    table: schema.sysJobLogs,
    timestamp: schema.sysJobLogs.startedAt,
    config: LOG_RETENTION_CONFIGS.job,
    override: "jobRetentionDays",
  },
] as const;

async function resolveRetention(
  configReader: ConfigRuntimeReader,
  config: (typeof LOG_TABLES)[number]["config"],
  override: number | undefined,
): Promise<ResolvedIntConfig | { source: "invalid" }> {
  if (override !== undefined) {
    return { value: override, source: "payload" };
  }
  const resolved = await configReader.getStrictInt({
    key: config.key,
    ...LOG_RETENTION_DAYS_RANGE,
  });
  return resolved.source === "missing"
    ? { value: config.defaultDays, source: "default" }
    : resolved;
}

export async function executeExpiredLogsCleanup({
  db,
  configReader,
  payload,
  signal,
  registerTimeoutSummary,
}: {
  db: Database;
  configReader: ConfigRuntimeReader;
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
  const mode = dryRun ? "[dryRun] " : "";
  const tables = LOG_TABLES.map((target) => ({
    ...target,
    policy: "留存期未确定",
    outcome: "未处理",
    scanned: 0,
    deleted: 0,
  }));
  const formatSummary = (title: string) =>
    [
      `${mode}${title}`,
      ...tables.map(
        ({ label, policy, scanned, deleted, outcome }) =>
          `${label}：${policy}，扫描 ${scanned} 条，删除 ${deleted} 条，${outcome}`,
      ),
    ].join("\n");
  registerTimeoutSummary(() =>
    formatSummary("截至超时已确认的分表进度。已开始的短语句可能在超时后完成。"),
  );
  let failed = false;

  for (const progress of tables) {
    signal.throwIfAborted();
    progress.outcome = "处理中";
    const { table, timestamp, config, override } = progress;
    try {
      const retention = await resolveRetention(configReader, config, payload[override]);
      signal.throwIfAborted();
      if (retention.source === "invalid") {
        failed = true;
        progress.policy = `配置 ${config.key} 非法（来源=config）`;
        progress.outcome = "已跳过";
        continue;
      }

      progress.policy = `保留期 ${retention.value} 天（来源=${retention.source}）`;
      if (retention.value === 0) {
        progress.outcome = "永久保留，已跳过";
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
          ? "已达到本轮单表删除上限（truncated: true）"
          : "已处理";
    } catch (error) {
      signal.throwIfAborted();
      failed = true;
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const { text } = truncateText(cause instanceof Error ? cause.message : String(cause), 500);
      progress.outcome = `处理失败：${text}`;
    }
  }

  signal.throwIfAborted();
  const summary = formatSummary(failed ? "日志留存清理失败" : "日志留存清理完成");
  if (failed) throw new Error(summary);
  return { summary };
}
