import type { Database } from "@workspace/db";
import type { Redis } from "ioredis";

import { startReconciliation } from "../../lib/async-utils";
import { createManagedWorkerPool } from "../../lib/bullmq";
import { logger } from "../../lib/observability";
import type { SettingsReader } from "../settings/reader";
import type { FileStorageService, ObjectStorageClient } from "../storage";
import {
  createScheduledJobsQueueHandle,
  type QueueRegistry,
  type ScheduledJobQueuePayload,
  type ScheduledJobsQueueHandle,
} from "./queue";
import { createBuiltinJobHandlerRegistry, type JobHandlerRegistry } from "./registry";
import {
  createScheduledJobService,
  type ReconcileSchedulersResult,
  type RecoverStaleJobLogsOptions,
  type RecoverStaleJobLogsResult,
  type ScheduledJobService,
} from "./service";
import {
  createScheduledJobsWorker,
  type JobFinalFailureCallback,
  type ScheduledJobsWorkerHandle,
} from "./worker";

const SCHEDULER_RECONCILE_INTERVAL_MS = 5000;

export interface JobsModule {
  readonly queueRegistry: QueueRegistry;
  readonly jobHandlerRegistry: JobHandlerRegistry;
  readonly scheduledJobsQueue: ScheduledJobsQueueHandle;
  readonly service: ScheduledJobService;
  reconcileSchedulers: () => Promise<ReconcileSchedulersResult>;
  recoverStaleJobLogs: (options?: RecoverStaleJobLogsOptions) => Promise<RecoverStaleJobLogsResult>;
  /**
   * Starts a BullMQ Worker consuming `scheduled-jobs` through this module's allowlisted registry.
   * Supports spawning 1..N worker handles (e.g. multi-replica tests); all active workers are
   * drained together on `close()`.
   */
  startWorker: (options?: {
    concurrency?: number;
    lockTtlMs?: number;
    reconcileIntervalMs?: number;
    staleGraceMs?: number;
    onFinalFailure?: JobFinalFailureCallback;
  }) => ScheduledJobsWorkerHandle;
  close: () => Promise<void>;
}

/**
 * Composes the Scheduled Jobs domain module (queue registry, allowlisted handler registry,
 * BullMQ scheduler handle, DB service, and 1..N tracked Worker lifecycle) behind one seam.
 */
export function createJobsModule(deps: {
  db: Database;
  redis: Redis;
  objectStorage: ObjectStorageClient;
  fileStorage: FileStorageService;
  settings: SettingsReader;
  queueRegistry: QueueRegistry;
  jobHandlerRegistry?: JobHandlerRegistry;
}): JobsModule {
  const { queueRegistry } = deps;
  const jobHandlerRegistry = deps.jobHandlerRegistry ?? createBuiltinJobHandlerRegistry();
  const scheduledJobsQueue = createScheduledJobsQueueHandle(deps.redis, { queueRegistry });
  const service = createScheduledJobService({
    db: deps.db,
    redis: deps.redis,
    settings: deps.settings,
    registry: jobHandlerRegistry,
    queueHandle: scheduledJobsQueue,
  });
  const workerPool = createManagedWorkerPool<ScheduledJobQueuePayload>();
  let stopReconciliation: (() => Promise<void>) | undefined;

  return {
    queueRegistry,
    jobHandlerRegistry,
    scheduledJobsQueue,
    service,
    reconcileSchedulers: () => service.reconcileSchedulers(),
    recoverStaleJobLogs: (options) => service.recoverStaleJobLogs(options),
    startWorker(options) {
      const reconcileIntervalMs = options?.reconcileIntervalMs ?? SCHEDULER_RECONCILE_INTERVAL_MS;
      stopReconciliation ??= startReconciliation(
        reconcileIntervalMs,
        async (signal) => {
          await service.reconcileSchedulers(signal);
          signal.throwIfAborted();
          const recovered = await service.recoverStaleJobLogs({
            staleGraceMs: options?.staleGraceMs,
          });
          if (recovered.recoveredCount > 0) {
            logger.warn(
              { scope: "jobs:sync", recoveredCount: recovered.recoveredCount },
              "Recovered stale running Scheduled Job logs",
            );
          }
        },
        (err) => logger.error({ scope: "jobs:sync", err }, "Scheduled Job reconciliation failed"),
      );
      return workerPool.track(
        createScheduledJobsWorker({
          db: deps.db,
          redis: deps.redis,
          registry: jobHandlerRegistry,
          objectStorage: deps.objectStorage,
          fileStorage: deps.fileStorage,
          queueName: scheduledJobsQueue.queueName,
          prefix: scheduledJobsQueue.prefix,
          concurrency: options?.concurrency,
          lockTtlMs: options?.lockTtlMs,
          settings: deps.settings,
          onFinalFailure: options?.onFinalFailure,
        }),
      );
    },
    async close() {
      await stopReconciliation?.();
      // Drain all active worker executions BEFORE closing queues (QueueRegistry is sole close owner).
      await workerPool.drainAll();
      await scheduledJobsQueue.close().catch(() => undefined);
      await queueRegistry.closeAll().catch(() => undefined);
    },
  };
}
