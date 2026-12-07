import type { ExportBizType } from "@workspace/shared";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createBullMQQueue,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../jobs/queue";

export interface ExportJobQueuePayload {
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
  let queueInstance: Queue<ExportJobQueuePayload> | null = null;

  function getQueue(): Queue<ExportJobQueuePayload> {
    if (!queueInstance) {
      queueInstance = createBullMQQueue<ExportJobQueuePayload>(redis, queueName, {
        prefix,
        queueRegistry: options?.queueRegistry,
        defaultJobOptions: {
          attempts: 2,
          backoff: { type: "exponential", delay: 2000 },
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      });
    }
    return queueInstance;
  }

  return {
    queueName,
    prefix,
    getQueue,
    async enqueue(payload: ExportJobQueuePayload): Promise<{ bullJobId: string }> {
      const queue = getQueue();
      const bullJobId = `export-job-${payload.exportJobId}`;
      const job = await queue.add(`export:${payload.bizType}:${payload.exportJobId}`, payload, {
        jobId: bullJobId,
      });
      return { bullJobId: job.id ?? bullJobId };
    },
    async close(): Promise<void> {
      if (queueInstance && !options?.queueRegistry) {
        const instance = queueInstance;
        queueInstance = null;
        await instance.close();
      } else {
        queueInstance = null;
      }
    },
  };
}
