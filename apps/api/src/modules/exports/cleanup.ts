import { type Database, schema } from "@workspace/db";
import { EXPORT_JOB_STATUSES, FILE_STATUSES } from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import { exportRetentionDaysSetting } from "@workspace/shared/settings";
import { and, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";

import { createApiTranslator } from "../../lib/i18n";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService, PurgeExpiredFilesResult } from "../storage";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface CleanupExpiredExportsInput {
  readonly db: Database;
  readonly fileStorage: FileStorageService;
  readonly settings: SettingsReader;
  readonly locale: Locale;
  readonly signal: AbortSignal;
  readonly registerTimeoutSummary: (formatProgress: () => string) => void;
  readonly retentionDaysOverride?: number;
  readonly dryRun?: boolean;
  readonly now?: Date;
}

export interface CleanupExpiredExportsResult extends PurgeExpiredFilesResult {
  readonly retentionDays: number;
  readonly retentionSource: "payload" | "config" | "default";
  readonly dryRun: boolean;
  readonly scannedExportJobCount: number;
  readonly updatedExportJobCount: number;
  readonly summary: string;
}

/**
 * Scans and cleans up:
 * 1) Completed `sys_export_jobs` past their explicit `expires_at` or past the effective retention window
 * 2) Associated export artifact files, expired temporary files (e.g. import error reports),
 *    and stale unconfirmed `pending` uploads via `fileStorage.purgeExpiredFiles(...)`
 *
 * Deletes private S3/RustFS objects idempotently and marks DB rows `expired` / `cleaned`.
 * When `dryRun: true`, performs read-only scanning with zero S3 or DB side effects.
 */
export async function executeExpiredExportsCleanup(
  input: CleanupExpiredExportsInput,
): Promise<CleanupExpiredExportsResult> {
  const now = input.now ?? new Date();
  const dryRun = Boolean(input.dryRun);
  const t = createApiTranslator(input.locale);
  const { signal } = input;
  const counts = {
    scannedExportJobCount: 0,
    scannedFileCount: 0,
    skippedFileCount: 0,
    failedFileCount: 0,
    deletedObjectCount: 0,
    updatedExportJobCount: 0,
    updatedFileCount: 0,
  };
  input.registerTimeoutSummary(() => t("jobLogs.exportCleanup.timeoutProgress", counts));
  signal.throwIfAborted();
  const { value: retentionDays, source: retentionSource } =
    input.retentionDaysOverride === undefined
      ? await input.settings.resolve(exportRetentionDaysSetting)
      : { value: input.retentionDaysOverride, source: "payload" as const };
  signal.throwIfAborted();

  const exportCutoff = new Date(now.getTime() - retentionDays * MS_PER_DAY);

  // 1. Find completed Export Jobs that have expired explicitly or exceeded current retentionDays
  const expiredExportJobs = await input.db
    .select({
      id: schema.sysExportJobs.id,
      fileId: schema.sysExportJobs.fileId,
    })
    .from(schema.sysExportJobs)
    .where(
      and(
        eq(schema.sysExportJobs.status, EXPORT_JOB_STATUSES.COMPLETED),
        or(
          and(isNotNull(schema.sysExportJobs.expiresAt), lte(schema.sysExportJobs.expiresAt, now)),
          lte(schema.sysExportJobs.createdAt, exportCutoff),
        ),
      ),
    );

  counts.scannedExportJobCount = expiredExportJobs.length;
  signal.throwIfAborted();
  const expiredExportJobIds = expiredExportJobs.map((job) => job.id);
  const linkedFileIds = Array.from(
    new Set(
      expiredExportJobs
        .map((job) => job.fileId)
        .filter((fileId): fileId is number => fileId !== null),
    ),
  );

  // 2. Delegate expired sys_files scanning, object deletion, and CLEANED transitions to fileStorage
  await input.fileStorage.purgeExpiredFiles({
    now,
    exportCutoff,
    linkedFileIds,
    dryRun,
    signal,
    onProgress: (progress) => {
      Object.assign(counts, progress);
    },
  });
  signal.throwIfAborted();

  if (!dryRun && expiredExportJobIds.length > 0) {
    const updatedJobs = await input.db
      .update(schema.sysExportJobs)
      .set({ status: EXPORT_JOB_STATUSES.EXPIRED })
      .where(
        and(
          inArray(schema.sysExportJobs.id, expiredExportJobIds),
          eq(schema.sysExportJobs.status, EXPORT_JOB_STATUSES.COMPLETED),
          // A skipped or failed object must remain discoverable by its expired Export Job.
          or(
            isNull(schema.sysExportJobs.fileId),
            inArray(
              schema.sysExportJobs.fileId,
              input.db
                .select({ id: schema.sysFiles.id })
                .from(schema.sysFiles)
                .where(eq(schema.sysFiles.status, FILE_STATUSES.CLEANED)),
            ),
          ),
        ),
      )
      .returning({ id: schema.sysExportJobs.id });
    counts.updatedExportJobCount = updatedJobs.length;
  }

  signal.throwIfAborted();
  const summary = t(dryRun ? "jobLogs.exportCleanup.preview" : "jobLogs.exportCleanup.completed", {
    ...counts,
    eligibleFileCount: counts.scannedFileCount - counts.skippedFileCount,
    days: retentionDays,
    source: retentionSource,
  });
  if (counts.failedFileCount > 0) throw new Error(summary);
  return { retentionDays, retentionSource, dryRun, ...counts, summary };
}
