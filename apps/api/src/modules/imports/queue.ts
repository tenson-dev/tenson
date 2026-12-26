import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/infra/bullmq";

export interface ImportJobQueuePayload {
  readonly importJobId: number;
  readonly module: string;
}

export function importQueueJobId(importJobId: number): string {
  return `import-job-${importJobId}`;
}

export function createImportJobsQueueHandle(
  redis: Redis,
  options?: {
    queueName?: string;
    prefix?: string;
    queueRegistry?: QueueRegistry;
  },
) {
  const queueName = options?.queueName ?? QUEUE_NAMES.IMPORT_JOBS;
  const prefix = options?.prefix ?? BULLMQ_KEY_PREFIX;
  const handle = createManagedQueueHandle<ImportJobQueuePayload>(redis, queueName, {
    prefix,
    queueRegistry: options?.queueRegistry,
    defaultJobOptions: {
      attempts: 1,
      removeOnComplete: 500,
      removeOnFail: 500,
    },
  });

  return {
    queueName: handle.queueName,
    prefix: handle.prefix,
    getQueue: handle.getQueue,

    async enqueue(payload: ImportJobQueuePayload): Promise<void> {
      await handle.getQueue().add(`import:${payload.module}`, payload, {
        jobId: importQueueJobId(payload.importJobId),
        attempts: 1,
      });
    },

    close: handle.close,
  };
}

export type ImportJobsQueueHandle = ReturnType<typeof createImportJobsQueueHandle>;
