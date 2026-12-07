import { type Database, schema } from "@workspace/db";
import {
  DEFAULT_EXPORT_RETENTION_DAYS,
  EXPORT_JOB_STATUSES,
  EXPORT_RETENTION_CONFIG_KEY,
} from "@workspace/shared";
import { and, eq, inArray, isNotNull, lte, or } from "drizzle-orm";

import {
  type ConfigRuntimeReader,
  type ConfigValueSource,
  createConfigRuntimeReader,
} from "../configs/service";
import type { FileStorageService } from "../storage";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export type RetentionDaysSource = ConfigValueSource;

export interface CleanupExpiredExportsInput {
  readonly db: Database;
  readonly fileStorage: FileStorageService;
  readonly configReader?: ConfigRuntimeReader;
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
  const configReader = input.configReader ?? createConfigRuntimeReader({ db: input.db });
  const { value: retentionDays, source: retentionSource } = await configReader.getInt({
    key: EXPORT_RETENTION_CONFIG_KEY,
    defaultValue: DEFAULT_EXPORT_RETENTION_DAYS,
    min: 1,
    max: 365,
    override: input.retentionDaysOverride,
  });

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

  const expiredExportJobIds = expiredExportJobs.map((job) => job.id);
  const linkedFileIds = Array.from(
    new Set(
      expiredExportJobs
        .map((job) => job.fileId)
        .filter((fileId): fileId is number => fileId !== null),
    ),
  );

  // 2. Delegate expired sys_files scanning, object deletion, and CLEANED transitions to fileStorage
  const filePurge = await input.fileStorage.purgeExpiredFiles({
    now,
    exportCutoff,
    linkedFileIds,
    dryRun,
  });

  if (dryRun) {
    const summary = `[dryRun] 过期清理试运行完成（保留期 ${retentionDays} 天，来源=${retentionSource}）：扫描到过期导出任务 ${expiredExportJobIds.length} 条、待清理文件对象 ${filePurge.scannedFileCount} 个（未删除对象或修改状态）`;
    return {
      retentionDays,
      retentionSource,
      dryRun: true,
      scannedExportJobCount: expiredExportJobIds.length,
      scannedFileCount: filePurge.scannedFileCount,
      deletedObjectCount: 0,
      updatedExportJobCount: 0,
      updatedFileCount: 0,
      summary,
    };
  }

  let updatedExportJobCount = 0;
  if (expiredExportJobIds.length > 0) {
    const updatedJobs = await input.db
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

  const summary = `过期导出与临时文件清理完成（保留期 ${retentionDays} 天，来源=${retentionSource}，dryRun=false）：扫描导出任务 ${expiredExportJobIds.length} 条、扫描文件 ${filePurge.scannedFileCount} 个、删除存储对象 ${filePurge.deletedObjectCount} 个、标记任务过期 ${updatedExportJobCount} 条、标记文件已清理 ${filePurge.updatedFileCount} 条`;

  return {
    retentionDays,
    retentionSource,
    dryRun: false,
    scannedExportJobCount: expiredExportJobIds.length,
    scannedFileCount: filePurge.scannedFileCount,
    deletedObjectCount: filePurge.deletedObjectCount,
    updatedExportJobCount,
    updatedFileCount: filePurge.updatedFileCount,
    summary,
  };
}
