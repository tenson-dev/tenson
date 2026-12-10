import type { Database } from "@workspace/db";
import type { Locale } from "@workspace/shared/i18n";
import type { Redis } from "ioredis";

import { createManagedWorkerPool } from "../../lib/bullmq";
import type { ConfigRuntimeReader } from "../configs/service";
import type { FileStorageService, ObjectStorageClient } from "../storage";
import {
  createQueueRegistry,
  createScheduledJobsQueueHandle,
  type QueueRegistry,
  type ScheduledJobQueuePayload,
  type ScheduledJobsQueueHandle,
} from "./queue";
import { createBuiltinJobHandlerRegistry, type JobHandlerRegistry } from "./registry";
import {
  createScheduledJobService,
  type ReconcileSchedulersResult,
  type ScheduledJobService,
} from "./service";
import {
  createScheduledJobsWorker,
  type JobFinalFailureCallback,
  type ScheduledJobsWorkerHandle,
} from "./worker";

export interface JobsModule {
  readonly queueRegistry: QueueRegistry;
  readonly jobHandlerRegistry: JobHandlerRegistry;
  readonly scheduledJobsQueue: ScheduledJobsQueueHandle;
  readonly service: ScheduledJobService;
  reconcileSchedulers: () => Promise<ReconcileSchedulersResult>;
  /**
   * Starts a BullMQ Worker consuming `scheduled-jobs` through this module's allowlisted registry.
   * Supports spawning 1..N worker handles (e.g. multi-replica tests); all active workers are
   * drained together on `close()`.
   */
  startWorker: (options?: {
    concurrency?: number;
    locale?: Locale;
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
  objectStorage?: ObjectStorageClient;
  fileStorage?: FileStorageService;
  configReader?: ConfigRuntimeReader;
  queueRegistry?: QueueRegistry;
  jobHandlerRegistry?: JobHandlerRegistry;
  scheduledJobsQueue?: ScheduledJobsQueueHandle;
}): JobsModule {
  const queueRegistry = deps.queueRegistry ?? createQueueRegistry();
  const jobHandlerRegistry = deps.jobHandlerRegistry ?? createBuiltinJobHandlerRegistry();
  const scheduledJobsQueue =
    deps.scheduledJobsQueue ?? createScheduledJobsQueueHandle(deps.redis, { queueRegistry });
  const service = createScheduledJobService({
    db: deps.db,
    registry: jobHandlerRegistry,
    queueHandle: scheduledJobsQueue,
  });
  const workerPool = createManagedWorkerPool<ScheduledJobQueuePayload>();

  return {
    queueRegistry,
    jobHandlerRegistry,
    scheduledJobsQueue,
    service,
    reconcileSchedulers: () => service.reconcileSchedulers(),
    startWorker(options) {
      return workerPool.track(
        createScheduledJobsWorker({
          db: deps.db,
          redis: deps.redis,
          registry: jobHandlerRegistry,
          objectStorage: deps.objectStorage,
          fileStorage: deps.fileStorage,
          configReader: deps.configReader,
          queueName: scheduledJobsQueue.queueName,
          prefix: scheduledJobsQueue.prefix,
          concurrency: options?.concurrency,
          locale: options?.locale,
          onFinalFailure: options?.onFinalFailure,
        }),
      );
    },
    async close() {
      // Drain all active worker executions BEFORE closing queues (QueueRegistry is sole close owner).
      await workerPool.drainAll();
      await scheduledJobsQueue.close().catch(() => undefined);
      await queueRegistry.closeAll().catch(() => undefined);
    },
  };
}
