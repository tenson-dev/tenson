import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { createGzip } from "node:zlib";

import { type Database, schema } from "@tenson/db";
import {
  JOB_LOG_STATUSES,
  LOG_CLEANUP_BATCH_SIZE,
  LOG_CLEANUP_MAX_DELETE_PER_TABLE,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import {
  logColdArchiveEnabledSetting,
  logColdArchivePrefixSetting,
  logRetentionDaysSettings,
  notificationRetentionDaysSettings,
} from "@tenson/shared/settings";
import { and, asc, inArray, lte } from "drizzle-orm";
import { z } from "zod";

import { truncateText } from "../../lib/async-utils";
import { createApiTranslator } from "../../lib/http/i18n";
import type { SettingsReader } from "../settings/reader";
import type { ObjectStorageClient } from "../storage";

const MS_PER_DAY = 86_400_000;

export const cleanupExpiredLogsPayloadSchema = z.strictObject({
  dryRun: z.boolean().default(false),
  coldArchive: z.boolean().optional(),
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

const CLEANUP_TABLES = [
  {
    kind: "audit" as const,
    label: "jobLogs.logCleanup.audit",
    table: schema.sysAuditLogs,
    timestamp: schema.sysAuditLogs.createdAt,
    setting: logRetentionDaysSettings.audit,
    override: "auditRetentionDays",
    archivable: true,
  },
  {
    kind: "login" as const,
    label: "jobLogs.logCleanup.login",
    table: schema.sysLoginLogs,
    timestamp: schema.sysLoginLogs.createdAt,
    setting: logRetentionDaysSettings.login,
    override: "loginRetentionDays",
    archivable: true,
  },
  {
    kind: "job" as const,
    label: "jobLogs.logCleanup.job",
    table: schema.sysJobLogs,
    timestamp: schema.sysJobLogs.startedAt,
    terminalStatus: inArray(schema.sysJobLogs.status, [
      JOB_LOG_STATUSES.SUCCESS,
      JOB_LOG_STATUSES.FAILED,
    ]),
    setting: logRetentionDaysSettings.job,
    override: "jobRetentionDays",
    archivable: false,
  },
  {
    kind: "notification",
    label: "jobLogs.logCleanup.notification",
    table: schema.sysNotifications,
    timestamp: schema.sysNotifications.createdAt,
    setting: notificationRetentionDaysSettings.inbox,
    archivable: false,
  },
  {
    kind: "delivery",
    label: "jobLogs.logCleanup.delivery",
    table: schema.sysNotificationDeliveries,
    timestamp: schema.sysNotificationDeliveries.createdAt,
    // failed 仍在等待重试。只有已结束的投递才按创建时间计算清理资格。
    terminalStatus: inArray(schema.sysNotificationDeliveries.status, [
      "delivered",
      "dead_letter",
      "cancelled",
      "skipped_preference",
      "skipped_quiet_hours",
      "skipped_degraded",
      "skipped_no_destination",
    ]),
    setting: notificationRetentionDaysSettings.delivery,
    archivable: false,
  },
] as const;

function buildArchiveObjectKey(
  prefix: string,
  kind: "audit" | "login",
  minId: number,
  maxId: number,
  now: Date,
): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const ts = now.toISOString().replace(/[:.]/g, "-");
  return `${prefix.replace(/\/+$/, "")}/${kind}/${yyyy}/${mm}/${dd}/${kind}-${minId}-${maxId}-${ts}.ndjson.gz`;
}

async function archiveLogBatch(options: {
  objectStorage: ObjectStorageClient;
  prefix: string;
  kind: "audit" | "login";
  rows: ReadonlyArray<{ id: number } & Record<string, unknown>>;
}) {
  const { objectStorage, prefix, kind, rows } = options;
  const minId = rows[0]!.id;
  const maxId = rows[rows.length - 1]!.id;
  const archivedAt = new Date();
  const archiveKey = buildArchiveObjectKey(prefix, kind, minId, maxId, archivedAt);

  const hash = createHash("sha256");
  let compressedBytes = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      compressedBytes += chunk.byteLength;
      callback(null, chunk);
    },
  });
  const ndjsonStream = Readable.from(
    (function* () {
      for (const row of rows) {
        yield `${JSON.stringify(row)}\n`;
      }
    })(),
  );
  const compressedStream = ndjsonStream.pipe(createGzip()).pipe(meter);

  await objectStorage.uploadStream({
    key: archiveKey,
    body: compressedStream,
    contentType: "application/gzip",
  });
  const sha256 = hash.digest("hex");

  const manifest = {
    version: 1,
    kind,
    archiveKey,
    rowCount: rows.length,
    minId,
    maxId,
    compressedBytes,
    sha256,
    archivedAt: archivedAt.toISOString(),
  };
  await objectStorage.uploadStream({
    key: `${archiveKey}.manifest.json`,
    body: JSON.stringify(manifest, null, 2),
    contentType: "application/json",
  });

  return manifest;
}

export async function executeExpiredLogsCleanup({
  db,
  settings,
  objectStorage,
  locale,
  payload,
  signal,
  registerTimeoutSummary,
}: {
  db: Database;
  settings: SettingsReader;
  objectStorage?: ObjectStorageClient;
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
  const coldArchiveResolved = await settings.resolve(logColdArchiveEnabledSetting);
  if (coldArchiveResolved.source === "invalid") {
    throw new Error(
      t("jobLogs.logCleanup.invalidRetention", { key: logColdArchiveEnabledSetting.key }),
    );
  }
  // Global cold archive cannot be disabled by a Scheduled Job payload override.
  const coldArchiveEnabled = coldArchiveResolved.value || payload.coldArchive === true;
  let archivePrefix: string = logColdArchivePrefixSetting.defaultValue;
  if (coldArchiveEnabled) {
    const prefixResolved = await settings.resolve(logColdArchivePrefixSetting);
    if (prefixResolved.source === "invalid") {
      throw new Error(
        t("jobLogs.logCleanup.invalidRetention", { key: logColdArchivePrefixSetting.key }),
      );
    }
    archivePrefix = prefixResolved.value;
  }

  const tables = CLEANUP_TABLES.map((target) => ({
    ...target,
    policy: t("jobLogs.logCleanup.unknownRetention"),
    outcome: t("jobLogs.logCleanup.pending"),
    scanned: 0,
    archived: 0,
    archiveFiles: 0,
    deleted: 0,
  }));
  const formatSummary = (title: string) =>
    [
      `${mode}${title}`,
      ...tables.map(({ label, policy, scanned, archived, archiveFiles, deleted, outcome }) =>
        archived > 0
          ? t("jobLogs.logCleanup.tableSummaryArchived", {
              label: t(label),
              policy,
              scanned,
              archived,
              files: archiveFiles,
              deleted,
              outcome,
            })
          : t("jobLogs.logCleanup.tableSummary", {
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
    const { kind, table, timestamp, setting, archivable } = progress;
    try {
      const overrideDays = "override" in progress ? payload[progress.override] : undefined;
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

      const eligible = and(
        lte(timestamp, new Date(now - retention.value * MS_PER_DAY)),
        "terminalStatus" in progress ? progress.terminalStatus : undefined,
      );

      if (dryRun) {
        progress.scanned = await db.$count(table, eligible);
      } else if (coldArchiveEnabled && archivable) {
        if (!objectStorage?.isConfigured) {
          failed = true;
          progress.outcome = t("jobLogs.logCleanup.archiveStorageUnconfigured");
          continue;
        }
        while (progress.deleted < maxDeletePerTable) {
          signal.throwIfAborted();
          const limit = Math.min(batchSize, maxDeletePerTable - progress.deleted);
          const rows =
            kind === "audit"
              ? await db
                  .select()
                  .from(schema.sysAuditLogs)
                  .where(eligible)
                  .orderBy(asc(schema.sysAuditLogs.id))
                  .limit(limit)
              : await db
                  .select()
                  .from(schema.sysLoginLogs)
                  .where(eligible)
                  .orderBy(asc(schema.sysLoginLogs.id))
                  .limit(limit);
          if (rows.length === 0) break;
          progress.scanned += rows.length;

          // Upload gzipped NDJSON + manifest FIRST; never delete DB rows unless archive upload succeeds.
          await archiveLogBatch({
            objectStorage,
            prefix: archivePrefix,
            kind,
            rows,
          });
          progress.archived += rows.length;
          progress.archiveFiles += 1;

          const ids = rows.map((row) => row.id);
          const result = await db.delete(table).where(inArray(table.id, ids));
          progress.deleted += result.rowCount ?? 0;
          if (rows.length < limit) break;
        }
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
