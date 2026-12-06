import type { Database } from "@workspace/db";
import type { Redis } from "ioredis";

import {
  createQueueRegistry,
  createScheduledJobsQueueHandle,
  type QueueRegistry,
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
  readonly reconcileSchedulers: () => Promise<ReconcileSchedulersResult>;
  readonly startWorker: (options?: {
    concurrency?: number;
    onFinalFailure?: JobFinalFailureCallback;
  }) => ScheduledJobsWorkerHandle;
  readonly close: () => Promise<void>;
}

/**
 * Single assembly point for Scheduled Job infrastructure (queue registry, allowlisted handlers,
 * BullMQ scheduler handle, worker lifecycle, and service).
 */
export function createJobsModule(deps: {
  db: Database;
  redis: Redis;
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
  let activeWorker: ScheduledJobsWorkerHandle | null = null;

  return {
    queueRegistry,
    jobHandlerRegistry,
    scheduledJobsQueue,
    service,
    reconcileSchedulers: () => service.reconcileSchedulers(),
    startWorker(options) {
      if (!activeWorker) {
        activeWorker = createScheduledJobsWorker({
          db: deps.db,
          redis: deps.redis,
          registry: jobHandlerRegistry,
          queueName: scheduledJobsQueue.queueName,
          prefix: scheduledJobsQueue.prefix,
          concurrency: options?.concurrency,
          onFinalFailure: options?.onFinalFailure,
        });
      }
      return activeWorker;
    },
    async close() {
      // Drain active worker executions BEFORE closing queues and underlying Redis connections.
      if (activeWorker) {
        const target = activeWorker;
        activeWorker = null;
        await target.close().catch(() => undefined);
      }
      await scheduledJobsQueue.close().catch(() => undefined);
      await queueRegistry.closeAll().catch(() => undefined);
    },
  };
}
