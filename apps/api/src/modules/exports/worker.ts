import { type Database, schema } from "@workspace/db";
import {
  DEFAULT_EXPORT_RETENTION_DAYS,
  EXPORT_JOB_STATUSES,
  EXPORT_RETENTION_CONFIG_KEY,
  FILE_BIZ_TYPES,
  hasPermissions,
  REALTIME_EVENT_TYPES,
} from "@workspace/shared";
import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@workspace/shared/i18n";
import { Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  wrapManagedWorker,
} from "../../lib/bullmq";
import { createApiTranslator } from "../../lib/i18n";
import { captureApiException, logger } from "../../lib/observability";
import { loadUserAuthzSnapshot } from "../authz/service";
import type { ConfigRuntimeReader } from "../configs/service";
import type { RealtimeEventHub } from "../events/hub";
import {
  createExcelPassThroughStream,
  loadExcelDictTranslatorFromDb,
  XLSX_MIME_TYPE,
} from "../excel";
import type { FileStorageService } from "../storage";
import type { ExportJobQueuePayload } from "./queue";
import type { ExportDefinitionRegistry } from "./registry";

export type ExportJobsWorkerHandle = ManagedWorkerHandle<ExportJobQueuePayload>;

export interface CreateExportJobsWorkerOptions {
  readonly db: Database;
  readonly redis: Redis;
  readonly fileStorage: FileStorageService;
  readonly eventHub: RealtimeEventHub;
  readonly registry: ExportDefinitionRegistry;
  readonly configReader: ConfigRuntimeReader;
  readonly queueName?: string;
  readonly prefix?: string;
  readonly concurrency?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Existing queued jobs had the original Chinese/Shanghai export preferences implicitly.
function readQueuedPreferences({
  locale = DEFAULT_REGIONAL_PREFERENCES.locale,
  timezone = DEFAULT_REGIONAL_PREFERENCES.timezone,
}: Partial<RegionalPreferences>): RegionalPreferences {
  return { locale, timezone };
}

export function createExportJobsWorker(
  options: CreateExportJobsWorkerOptions,
): ExportJobsWorkerHandle {
  const { db, redis, fileStorage, eventHub, registry, configReader } = options;
  const queueName = options.queueName ?? QUEUE_NAMES.EXPORT_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;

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
      const preferences = readQueuedPreferences(bullJob.data);
      const t = createApiTranslator(preferences.locale);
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

      const definition = registry.get(row.bizType);
      if (!definition) {
        await markJobFailed(row.id, t("excel.jobTypeUnsupported", { type: row.bizType }));
        return;
      }

      // Re-validate actor account status and latest Authorization Snapshot directly from DB
      // so permissions revoked while queued can never leak unauthorized data.
      const [creator] = await db
        .select({ id: schema.sysUsers.id, banned: schema.sysUsers.banned })
        .from(schema.sysUsers)
        .where(eq(schema.sysUsers.id, row.createdBy))
        .limit(1);

      if (!creator || creator.banned) {
        await markJobFailed(row.id, t("excel.jobUserUnavailable"));
        return;
      }

      const freshAuthz = await loadUserAuthzSnapshot(db, row.createdBy);
      if (
        !freshAuthz ||
        freshAuthz.deptId === null ||
        !hasPermissions(freshAuthz.permissions, freshAuthz.isSuperAdmin, definition.permission)
      ) {
        await markJobFailed(row.id, t("excel.jobPermissionRevoked"));
        return;
      }

      try {
        const parsedFilters = definition.filterSchema.safeParse(row.queryParams ?? {});
        if (!parsedFilters.success) {
          await markJobFailed(row.id, t("excel.jobFiltersInvalid"));
          return;
        }

        const { value: retentionDays } = await configReader.getInt({
          key: EXPORT_RETENTION_CONFIG_KEY,
          defaultValue: DEFAULT_EXPORT_RETENTION_DAYS,
          min: 1,
          max: 365,
        });
        const expiresAt = new Date(Date.now() + retentionDays * MS_PER_DAY);
        const presentation = definition.presentation(preferences);
        const dictTranslator = await loadExcelDictTranslatorFromDb(
          db,
          definition.dictCodes,
          preferences.locale,
        );

        const { stream, completion } = createExcelPassThroughStream({
          sheetName: presentation.sheetName,
          columns: presentation.columns,
          preferences,
          batches: definition.iterateBatches(parsedFilters.data, freshAuthz),
          dictTranslator,
        });

        const [managedFile, streamResult] = await Promise.all([
          fileStorage.createManagedFileFromStream({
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
        const maxAttempts = bullJob.opts.attempts ?? 1;
        const isFinalFailure = bullJob.attemptsMade + 1 >= maxAttempts;
        logger.error(
          {
            scope: "exports:worker",
            exportJobId: row.id,
            bizType: row.bizType,
            attemptsMade: bullJob.attemptsMade + 1,
            maxAttempts,
            isFinalFailure,
            err: error,
          },
          "[exports:worker] Export job execution failed",
        );
        if (isFinalFailure) {
          captureApiException(error, {
            scope: "exports:worker",
            userId: row.createdBy,
            tags: {
              exportJobId: String(row.id),
              bizType: row.bizType,
            },
            extra: {
              exportJobId: row.id,
              bizType: row.bizType,
              fileName: row.fileName,
              attemptsMade: bullJob.attemptsMade + 1,
              maxAttempts,
            },
          });
          await markJobFailed(row.id, t("excel.jobFailed")).catch(() => undefined);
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

  return wrapManagedWorker(worker, {
    logTag: "exports:worker",
    queueName,
  });
}
