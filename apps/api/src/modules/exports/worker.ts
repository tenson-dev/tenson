import { type Database, schema } from "@workspace/db";
import {
  EXPORT_JOB_ERROR_CODES,
  FILE_BIZ_TYPES,
  hasPermissions,
  type PermissionCode,
  REALTIME_EVENT_TYPES,
} from "@workspace/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@workspace/shared/i18n";
import { exportRetentionDaysSetting } from "@workspace/shared/settings";
import { Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import { startReconciliation } from "../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  wrapManagedWorker,
} from "../../lib/bullmq";
import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { captureApiException, logger } from "../../lib/observability";
import { loadUserAuthzSnapshot } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import {
  createExcelPassThroughStream,
  loadExcelDictTranslatorFromDb,
  XLSX_MIME_TYPE,
} from "../excel";
import { enforceQuota, type Metering } from "../metering/policies";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService } from "../storage";
import type { ExportJobLifecycle } from "./lifecycle";
import type { ExportJobQueuePayload } from "./queue";
import { chargeAdditionalRows, exportQuotas, releaseRows } from "./quota";
import { type ExportDefinitionRegistry, resolveExportPresentation } from "./registry";
import { createExportReader } from "./rows";

export type ExportJobsWorkerHandle = ManagedWorkerHandle<ExportJobQueuePayload>;

export interface CreateExportJobsWorkerOptions {
  readonly db: Database;
  readonly redis: Redis;
  readonly fileStorage: FileStorageService;
  readonly eventHub: RealtimeEventHub;
  readonly registry: ExportDefinitionRegistry;
  readonly permissionCodes?: readonly PermissionCode[];
  readonly settings: SettingsReader;
  readonly lifecycle: ExportJobLifecycle;
  readonly metering?: Metering;
  readonly queueName?: string;
  readonly prefix?: string;
  readonly concurrency?: number;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 1000;

export function createExportJobsWorker(
  options: CreateExportJobsWorkerOptions,
): ExportJobsWorkerHandle {
  const { db, redis, fileStorage, eventHub, registry, settings, lifecycle, metering } = options;
  const queueName = options.queueName ?? QUEUE_NAMES.EXPORT_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;

  const worker = new Worker<ExportJobQueuePayload>(
    queueName,
    async (bullJob) => {
      const { exportJobId, bizType } = bullJob.data;
      // Queued jobs can predate persisted request preferences.
      let preferences = {
        locale: bullJob.data.locale ?? DEFAULT_REGIONAL_PREFERENCES.locale,
        timezone: bullJob.data.timezone ?? DEFAULT_REGIONAL_PREFERENCES.timezone,
      };
      let t = createApiTranslator(preferences.locale);
      let row: schema.ExportJobRow | undefined;
      try {
        row = await lifecycle.beginAttempt(exportJobId);
        if (!row) return;
        preferences = row.preferences ?? preferences;
        t = createApiTranslator(preferences.locale);

        const definition = registry.get(row.bizType);
        if (!definition) {
          await lifecycle.fail(row.id, t("excel.jobTypeUnsupported", { type: row.bizType }));
          return;
        }

        // Revalidate the User and Authorization Snapshot when actual execution begins.
        const [creator] = await db
          .select({
            banned: schema.sysUsers.banned,
            deletedAt: schema.sysUsers.deletedAt,
            departmentStatus: schema.sysDepartments.status,
          })
          .from(schema.sysUsers)
          .leftJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id))
          .where(eq(schema.sysUsers.id, row.createdBy))
          .limit(1);
        if (!creator || creator.banned || creator.deletedAt !== null) {
          await lifecycle.fail(row.id, t("excel.jobUserUnavailable"));
          return;
        }

        const freshAuthz = await loadUserAuthzSnapshot(db, row.createdBy, options.permissionCodes);
        if (
          creator.departmentStatus !== "active" ||
          freshAuthz.deptId === null ||
          !hasPermissions(freshAuthz.permissions, freshAuthz.isSuperAdmin, definition.permission)
        ) {
          await lifecycle.fail(row.id, t("excel.jobPermissionRevoked"));
          return;
        }

        const { agentRun: _agentRun, ...query } = row.queryParams;
        const request = definition.requestSchema.safeParse(query);
        if (!request.success) {
          await lifecycle.fail(row.id, t("excel.jobFiltersInvalid"));
          return;
        }

        const reader = createExportReader(definition, request.data, freshAuthz);
        if (request.data.rows.kind === "selected") await reader.count();

        const retentionDays = await settings.get(exportRetentionDaysSetting);
        const expiresAt = new Date(Date.now() + retentionDays * MS_PER_DAY);
        const presentation = resolveExportPresentation(
          definition,
          preferences,
          request.data.columns,
        );
        const dictTranslator = await loadExcelDictTranslatorFromDb(
          db,
          definition.dictCodes,
          preferences.locale,
        );
        const { stream, completion } = createExcelPassThroughStream({
          sheetName: presentation.sheetName,
          columns: presentation.columns,
          preferences,
          batches: reader.batches(),
          dictTranslator,
        });

        // The stream can fail while the upload is draining. The link awaits that outcome
        // inside the same transaction that publishes the file and completes the Export Job.
        void completion.catch(() => undefined);
        let finishedAt = new Date();
        const { quotaReservation: reservation, totalRows: estimated } = row;
        try {
          await fileStorage.createManagedFileFromStream(
            {
              originalName: row.fileName,
              mimeType: XLSX_MIME_TYPE,
              extension: ".xlsx",
              bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
              deptId: freshAuthz.deptId,
              createdBy: row.createdBy,
              expiresAt,
              body: stream,
            },
            async (tx, file) => {
              const { totalRows } = await completion;
              reader.assertComplete(totalRows);
              finishedAt = new Date();
              await lifecycle.complete(tx, exportJobId, {
                fileId: file.id,
                expiresAt,
                totalRows,
                finishedAt,
              });
              if (!metering) return;
              if (!reservation) {
                // Pre-migration jobs and manual retries have no debit to reconcile.
                await enforceQuota(metering, await exportQuotas(tx, freshAuthz), {
                  metricCode: "export.rows",
                  quantity: BigInt(totalRows),
                });
              } else if (totalRows > estimated) {
                await chargeAdditionalRows(tx, metering, reservation, totalRows - estimated);
              }
            },
          );
        } catch (error) {
          stream.destroy();
          throw error;
        }

        await lifecycle.notify(exportJobId, row.queryParams, "completed");
        if (metering) {
          const { totalRows } = await completion;
          metering.record({
            metricCode: "export.rows",
            quantity: BigInt(totalRows),
            userId: row.createdBy,
            deptId: reservation?.deptId ?? freshAuthz.deptId,
            idempotencyKey: `export:job:${exportJobId}`,
            metadata: { exportJobId, bizType },
          });
          if (reservation && totalRows < estimated) {
            await releaseRows(metering, reservation, estimated - totalRows);
          }
        }
        await eventHub.publishToUser(row.createdBy, {
          type: REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
          payload: {
            jobId: String(row.id),
            fileName: row.fileName,
            downloadUrl: "/api/exports/" + row.id + "/download",
            completedAt: finishedAt.toISOString(),
          },
        });
      } catch (error) {
        if (error instanceof DomainError && (error.status === 402 || error.status === 429)) {
          await lifecycle.fail(exportJobId, t(error.messageKey, error.messageParams));
          return;
        }
        if (error instanceof DomainError && error.messageKey === "errors.exportSelectionChanged") {
          // 选中范围已失效，只有重新选择才可以发起下一次导出。
          await lifecycle.fail(exportJobId, t(error.messageKey), {
            errorCode: EXPORT_JOB_ERROR_CODES.SELECTION_CHANGED,
          });
          return;
        }
        const attemptsMade = bullJob.attemptsMade + 1;
        const maxAttempts = bullJob.opts.attempts ?? 1;
        const isFinalFailure = attemptsMade >= maxAttempts;
        const tags = { exportJobId: String(exportJobId), bizType };
        logger.error(
          {
            scope: "exports:worker",
            ...tags,
            attemptsMade,
            maxAttempts,
            isFinalFailure,
            err: error,
          },
          "[exports:worker] Export Job attempt failed",
        );
        if (isFinalFailure) {
          captureApiException(error, {
            scope: "exports:worker",
            userId: row?.createdBy,
            tags,
            extra: { ...tags, fileName: row?.fileName, attemptsMade, maxAttempts },
          });
          await lifecycle.fail(exportJobId, t("excel.jobFailed")).catch((persistenceError) => {
            logger.error(
              { scope: "exports:worker", ...tags, err: persistenceError },
              "[exports:worker] Could not persist the final failure for reconciliation",
            );
          });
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

  const handle = wrapManagedWorker(worker, { logTag: "exports:worker", queueName });
  const stopReconciliation = startReconciliation(
    RECONCILE_INTERVAL_MS,
    (signal) => lifecycle.reconcile(signal),
    (err) => logger.error({ scope: "exports:worker", err }, "Export Job reconciliation failed"),
  );

  return {
    ...handle,
    async close() {
      await Promise.all([handle.close(), stopReconciliation()]);
    },
  };
}
