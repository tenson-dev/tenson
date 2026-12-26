import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/infra/bullmq";

export interface WebhookDeliveryQueuePayload {
  readonly deliveryId: string;
}

export interface WebhookDeliveriesQueueHandle {
  readonly queueName: string;
  readonly prefix: string;
  getQueue: () => Queue<WebhookDeliveryQueuePayload>;
  enqueue: (
    payload: WebhookDeliveryQueuePayload,
    options?: { attempts?: number; retryBaseDelayMs?: number },
  ) => Promise<{ bullJobId: string }>;
  close: () => Promise<void>;
}

export function createWebhookDeliveriesQueueHandle(
  redis: Redis,
  options?: {
    queueName?: string;
    prefix?: string;
    queueRegistry?: QueueRegistry;
    retryBaseDelayMs?: number;
  },
): WebhookDeliveriesQueueHandle {
  const queueName = options?.queueName ?? QUEUE_NAMES.WEBHOOK_DELIVERIES;
  const prefix = options?.prefix ?? BULLMQ_KEY_PREFIX;
  const defaultDelayMs = options?.retryBaseDelayMs ?? 5_000;
  const managedQueue = createManagedQueueHandle<WebhookDeliveryQueuePayload>(redis, queueName, {
    prefix,
    queueRegistry: options?.queueRegistry,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: "exponential", delay: defaultDelayMs },
      removeOnComplete: 1_000,
      removeOnFail: 1_000,
    },
  });

  return {
    queueName: managedQueue.queueName,
    prefix: managedQueue.prefix,
    getQueue: managedQueue.getQueue,
    async enqueue(payload, enqueueOptions) {
      const queue = managedQueue.getQueue();
      const jobId = `webhook-delivery-${payload.deliveryId}`;
      const existing = await queue.getJob(jobId);
      if (existing) {
        const state = await existing.getState();
        if (state === "failed" || state === "completed") {
          await existing.remove();
        }
      }
      const job = await queue.add(`webhook:${payload.deliveryId}`, payload, {
        jobId,
        attempts: enqueueOptions?.attempts ?? 5,
        backoff: {
          type: "exponential",
          delay: enqueueOptions?.retryBaseDelayMs ?? defaultDelayMs,
        },
      });
      return { bullJobId: job.id ?? jobId };
    },
    close: managedQueue.close,
  };
}
