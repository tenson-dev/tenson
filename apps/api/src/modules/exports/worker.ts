import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import {
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  FILE_BIZ_TYPES,
  hasPermissions,
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
} from "@workspace/shared";
import { Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import type { AuthzService } from "../authz/service";
import { loadUserAuthzSnapshot } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import {
  createExcelPassThroughStream,
  loadExcelDictTranslatorFromDb,
  XLSX_MIME_TYPE,
} from "../excel";
import { BULLMQ_KEY_PREFIX, createBullMQConnectionOptions, QUEUE_NAMES } from "../jobs/queue";
import type { SessionGovernanceService } from "../sessions/service";
import { createFileStorageService, type ObjectStorageClient } from "../storage";
import {
  USER_EXPORT_COLUMNS,
  USER_EXPORT_DICT_CODES,
  USER_EXPORT_SHEET_NAME,
} from "../users/export";
import { userExportQuerySchema } from "../users/schema";
import { createUserService } from "../users/service";
import type { ExportJobQueuePayload } from "./queue";
import { resolveExportRetentionDays } from "./service";

export interface ExportJobsWorkerHandle {
  readonly worker: Worker<ExportJobQueuePayload>;
  waitUntilReady: () => Promise<void>;
  close: () => Promise<void>;
}

export interface CreateExportJobsWorkerOptions {
  readonly db: Database;
  readonly redis: Redis;
  readonly authzService: AuthzService;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly objectStorage: ObjectStorageClient;
  readonly eventHub: RealtimeEventHub;
  readonly queueName?: string;
  readonly prefix?: string;
  readonly concurrency?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function createExportJobsWorker(
  options: CreateExportJobsWorkerOptions,
): ExportJobsWorkerHandle {
  const { db, redis, authzService, fieldCryptoKeyRing, objectStorage, eventHub } = options;
  const queueName = options.queueName ?? QUEUE_NAMES.EXPORT_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;

  const fileStorageService = createFileStorageService({ db, storage: objectStorage });
  // Export worker only reads Users; sessionGovernance is never invoked on read-only export batches.
  const userService = createUserService(
    db,
    authzService,
    undefined as unknown as SessionGovernanceService,
    fieldCryptoKeyRing,
  );

  async function markJobFailed(exportJobId: number, reason: string): Promise<void> {
    await db
      .update(schema.sysExportJobs)
      .set({
        status: EXPORT_JOB_STATUSES.FAILED,
        errorMessage: reason.slice(0, 1000),
        finishedAt: new Date(),
      })
      .where(eq(schema.sysExportJobs.id, exportJobId));
  }

  const worker = new Worker<ExportJobQueuePayload>(
    queueName,
    async (bullJob) => {
      const { exportJobId } = bullJob.data;
      const [row] = await db
        .select()
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, exportJobId))
        .limit(1);

      if (!row) {
        return;
      }
      if (
        row.status === EXPORT_JOB_STATUSES.COMPLETED ||
        row.status === EXPORT_JOB_STATUSES.EXPIRED
      ) {
        return;
      }

      await db
        .update(schema.sysExportJobs)
        .set({
          status: EXPORT_JOB_STATUSES.PROCESSING,
          errorMessage: null,
        })
        .where(eq(schema.sysExportJobs.id, row.id));

      // Re-validate actor account status and latest Authorization Snapshot directly from DB
      // so permissions revoked while queued can never leak unauthorized data.
      const [creator] = await db
        .select({ id: schema.user.id, banned: schema.user.banned })
        .from(schema.user)
        .where(eq(schema.user.id, row.createdBy))
        .limit(1);

      if (!creator || creator.banned) {
        await markJobFailed(row.id, "发起人账号不存在或已停用，导出任务已终止");
        return;
      }

      const freshAuthz = await loadUserAuthzSnapshot(db, row.createdBy);
      if (
        !freshAuthz ||
        freshAuthz.deptId === null ||
        !hasPermissions(
          freshAuthz.permissions,
          freshAuthz.isSuperAdmin,
          PERMISSIONS.SYSTEM_USER_EXPORT,
        )
      ) {
        await markJobFailed(row.id, "发起人导出权限已撤销或缺少部门归属，导出任务已终止");
        return;
      }

      try {
        if (row.bizType !== EXPORT_BIZ_TYPES.USERS) {
          await markJobFailed(row.id, `不支持的导出业务类型：${String(row.bizType)}`);
          return;
        }

        const parsedFilters = userExportQuerySchema.safeParse(row.queryParams ?? {});
        if (!parsedFilters.success) {
          await markJobFailed(row.id, "导出筛选参数已失效，无法执行");
          return;
        }

        const retentionDays = await resolveExportRetentionDays(db);
        const expiresAt = new Date(Date.now() + retentionDays * MS_PER_DAY);
        const dictTranslator = await loadExcelDictTranslatorFromDb(db, USER_EXPORT_DICT_CODES);

        const { stream, completion } = createExcelPassThroughStream({
          sheetName: USER_EXPORT_SHEET_NAME,
          columns: USER_EXPORT_COLUMNS,
          batches: userService.iterateExportBatches(parsedFilters.data, freshAuthz, {
            batchSize: 1000,
          }),
          dictTranslator,
        });

        const [managedFile, streamResult] = await Promise.all([
          fileStorageService.createManagedFileFromStream({
            originalName: row.fileName,
            mimeType: XLSX_MIME_TYPE,
            extension: ".xlsx",
            bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
            deptId: freshAuthz.deptId,
            createdBy: row.createdBy,
            expiresAt,
            body: stream,
          }),
          completion,
        ]);

        const finishedAt = new Date();
        await db
          .update(schema.sysExportJobs)
          .set({
            status: EXPORT_JOB_STATUSES.COMPLETED,
            totalRows: streamResult.totalRows,
            fileId: managedFile.id,
            expiresAt,
            finishedAt,
            errorMessage: null,
          })
          .where(eq(schema.sysExportJobs.id, row.id));

        await eventHub.publishToUser(row.createdBy, {
          type: REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
          payload: {
            jobId: String(row.id),
            fileName: row.fileName,
            downloadUrl: `/api/exports/${row.id}/download`,
            completedAt: finishedAt.toISOString(),
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const maxAttempts = bullJob.opts.attempts ?? 1;
        if (bullJob.attemptsMade + 1 >= maxAttempts) {
          await markJobFailed(row.id, `导出执行失败：${message}`).catch(() => undefined);
        }
        throw error;
      }
    },
    {
      connection: createBullMQConnectionOptions(redis),
      prefix,
      concurrency: options.concurrency ?? 2,
    },
  );

  return {
    worker,
    async waitUntilReady() {
      await worker.waitUntilReady();
    },
    async close() {
      await worker.close();
    },
  };
}
