import { type Database, schema } from "@workspace/db";
import {
  DEFAULT_EXPORT_RETENTION_DAYS,
  EXPORT_JOB_STATUSES,
  EXPORT_RETENTION_CONFIG_KEY,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
} from "@workspace/shared";
import { and, eq, inArray, isNotNull, lte, ne, or } from "drizzle-orm";

import type { ObjectStorageClient } from "../storage";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PENDING_UPLOAD_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000;

export type RetentionDaysSource = "payload" | "config" | "default";

export interface CleanupExpiredExportsInput {
  readonly db: Database;
  readonly objectStorage: ObjectStorageClient;
  readonly retentionDaysOverride?: number;
  readonly dryRun?: boolean;
  readonly now?: Date;
}

export interface CleanupExpiredExportsResult {
  readonly retentionDays: number;
  readonly retentionSource: RetentionDaysSource;
  readonly dryRun: boolean;
  readonly scannedExportJobCount: number;
  readonly scannedFileCount: number;
  readonly deletedObjectCount: number;
  readonly updatedExportJobCount: number;
  readonly updatedFileCount: number;
  readonly summary: string;
}

async function resolveEffectiveRetentionDays(
  db: Database,
  override?: number,
): Promise<{ readonly days: number; readonly source: RetentionDaysSource }> {
  if (override !== undefined) {
    return { days: override, source: "payload" };
  }

  const [row] = await db
    .select({ configValue: schema.sysConfigs.configValue })
    .from(schema.sysConfigs)
    .where(eq(schema.sysConfigs.configKey, EXPORT_RETENTION_CONFIG_KEY))
    .limit(1);

  if (row) {
    const parsed = Number.parseInt(row.configValue.trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 365) {
      return { days: parsed, source: "config" };
    }
  }

  return { days: DEFAULT_EXPORT_RETENTION_DAYS, source: "default" };
}

/**
 * Scans and cleans up:
 * 1) Completed `sys_export_jobs` past their explicit `expires_at` or past the effective retention window
 * 2) Associated export artifact files, expired temporary files (e.g. import error reports),
 *    and stale unconfirmed `pending` uploads in `sys_files`
 *
 * Deletes private S3/RustFS objects idempotently and marks DB rows `expired` / `cleaned`.
 * When `dryRun: true`, performs read-only scanning with zero S3 or DB side effects.
 */
export async function executeExpiredExportsCleanup(
  input: CleanupExpiredExportsInput,
): Promise<CleanupExpiredExportsResult> {
  const now = input.now ?? new Date();
  const dryRun = Boolean(input.dryRun);
  const { days: retentionDays, source: retentionSource } = await resolveEffectiveRetentionDays(
    input.db,
    input.retentionDaysOverride,
  );

  const exportCutoff = new Date(now.getTime() - retentionDays * MS_PER_DAY);
  const pendingCutoff = new Date(now.getTime() - PENDING_UPLOAD_FALLBACK_TTL_MS);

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

  const expiredExportJobIds = expiredExportJobs.map((job) => job.id);
  const linkedFileIds = Array.from(
    new Set(
      expiredExportJobs
        .map((job) => job.fileId)
        .filter((fileId): fileId is number => fileId !== null),
    ),
  );

  // 2. Find all uncleaned sys_files eligible for purge (never touching permanent ready attachments)
  const fileConditions = [
    and(isNotNull(schema.sysFiles.expiresAt), lte(schema.sysFiles.expiresAt, now)),
    and(
      eq(schema.sysFiles.bizType, FILE_BIZ_TYPES.EXPORT_ARTIFACT),
      lte(schema.sysFiles.createdAt, exportCutoff),
    ),
    and(
      eq(schema.sysFiles.status, FILE_STATUSES.PENDING),
      lte(schema.sysFiles.createdAt, pendingCutoff),
    ),
  ];

  if (linkedFileIds.length > 0) {
    fileConditions.push(inArray(schema.sysFiles.id, linkedFileIds));
  }

  const expiredFiles = await input.db
    .select({
      id: schema.sysFiles.id,
      objectKey: schema.sysFiles.objectKey,
    })
    .from(schema.sysFiles)
    .where(and(ne(schema.sysFiles.status, FILE_STATUSES.CLEANED), or(...fileConditions)));

  const expiredFileIds = expiredFiles.map((file) => file.id);
  const uniqueObjectKeys = Array.from(new Set(expiredFiles.map((file) => file.objectKey)));

  if (dryRun) {
    const summary = `[dryRun] 过期清理试运行完成（保留期 ${retentionDays} 天，来源=${retentionSource}）：扫描到过期导出任务 ${expiredExportJobIds.length} 条、待清理文件对象 ${expiredFileIds.length} 个（未删除对象或修改状态）`;
    return {
      retentionDays,
      retentionSource,
      dryRun: true,
      scannedExportJobCount: expiredExportJobIds.length,
      scannedFileCount: expiredFileIds.length,
      deletedObjectCount: 0,
      updatedExportJobCount: 0,
      updatedFileCount: 0,
      summary,
    };
  }

  let deletedObjectCount = 0;
  if (uniqueObjectKeys.length > 0) {
    deletedObjectCount = await input.objectStorage.deleteObjects(uniqueObjectKeys);
  }

  let updatedExportJobCount = 0;
  let updatedFileCount = 0;

  if (expiredExportJobIds.length > 0 || expiredFileIds.length > 0) {
    await input.db.transaction(async (tx) => {
      if (expiredExportJobIds.length > 0) {
        const updatedJobs = await tx
          .update(schema.sysExportJobs)
          .set({ status: EXPORT_JOB_STATUSES.EXPIRED })
          .where(
            and(
              inArray(schema.sysExportJobs.id, expiredExportJobIds),
              eq(schema.sysExportJobs.status, EXPORT_JOB_STATUSES.COMPLETED),
            ),
          )
          .returning({ id: schema.sysExportJobs.id });
        updatedExportJobCount = updatedJobs.length;
      }

      if (expiredFileIds.length > 0) {
        const updatedFiles = await tx
          .update(schema.sysFiles)
          .set({ status: FILE_STATUSES.CLEANED })
          .where(
            and(
              inArray(schema.sysFiles.id, expiredFileIds),
              ne(schema.sysFiles.status, FILE_STATUSES.CLEANED),
            ),
          )
          .returning({ id: schema.sysFiles.id });
        updatedFileCount = updatedFiles.length;
      }
    });
  }

  const summary = `过期导出与临时文件清理完成（保留期 ${retentionDays} 天，来源=${retentionSource}，dryRun=false）：扫描导出任务 ${expiredExportJobIds.length} 条、扫描文件 ${expiredFileIds.length} 个、删除存储对象 ${deletedObjectCount} 个、标记任务过期 ${updatedExportJobCount} 条、标记文件已清理 ${updatedFileCount} 条`;

  return {
    retentionDays,
    retentionSource,
    dryRun: false,
    scannedExportJobCount: expiredExportJobIds.length,
    scannedFileCount: expiredFileIds.length,
    deletedObjectCount,
    updatedExportJobCount,
    updatedFileCount,
    summary,
  };
}
