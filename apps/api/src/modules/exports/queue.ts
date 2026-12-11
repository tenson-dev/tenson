import type { ExportBizType } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/bullmq";

export interface ExportJobQueuePayload extends RegionalPreferences {
  readonly exportJobId: number;
  readonly bizType: ExportBizType;
}

export interface ExportJobsQueueHandle {
  readonly queueName: string;
  readonly prefix: string;
  getQueue: () => Queue<ExportJobQueuePayload>;
  enqueue: (payload: ExportJobQueuePayload) => Promise<{ bullJobId: string }>;
  close: () => Promise<void>;
}

export function exportQueueJobId(exportJobId: number): string {
  return `export-job-${exportJobId}`;
}

export function createExportJobsQueueHandle(
  redis: Redis,
  options?: {
    queueName?: string;
    prefix?: string;
    queueRegistry?: QueueRegistry;
  },
): ExportJobsQueueHandle {
  const queueName = options?.queueName ?? QUEUE_NAMES.EXPORT_JOBS;
  const prefix = options?.prefix ?? BULLMQ_KEY_PREFIX;
  const managedQueue = createManagedQueueHandle<ExportJobQueuePayload>(redis, queueName, {
    prefix,
    queueRegistry: options?.queueRegistry,
    defaultJobOptions: {
      attempts: 2,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: 500,
      removeOnFail: 500,
    },
  });

  return {
    queueName: managedQueue.queueName,
    prefix: managedQueue.prefix,
    getQueue: managedQueue.getQueue,
    async enqueue(payload: ExportJobQueuePayload): Promise<{ bullJobId: string }> {
      const queue = managedQueue.getQueue();
      const bullJobId = exportQueueJobId(payload.exportJobId);
      const job = await queue.add(`export:${payload.bizType}:${payload.exportJobId}`, payload, {
        jobId: bullJobId,
      });
      return { bullJobId: job.id ?? bullJobId };
    },
    close: managedQueue.close,
  };
}
