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

export interface JobsModule {
  readonly queueRegistry: QueueRegistry;
  readonly jobHandlerRegistry: JobHandlerRegistry;
  readonly scheduledJobsQueue: ScheduledJobsQueueHandle;
  readonly service: ScheduledJobService;
  readonly reconcileSchedulers: () => Promise<ReconcileSchedulersResult>;
  readonly close: () => Promise<void>;
}

/**
 * Single assembly point for Scheduled Job infrastructure (queue registry, allowlisted handlers,
 * BullMQ scheduler handle, and service), avoiding scattered 4-object wiring across entrypoints.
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

  return {
    queueRegistry,
    jobHandlerRegistry,
    scheduledJobsQueue,
    service,
    reconcileSchedulers: () => service.reconcileSchedulers(),
    async close() {
      await scheduledJobsQueue.close().catch(() => undefined);
      await queueRegistry.closeAll().catch(() => undefined);
    },
  };
}
