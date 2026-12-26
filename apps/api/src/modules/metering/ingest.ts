import { type Database, schema } from "@tenson/db";
import { createMeter, createQuotaGuard, type UsageEvent } from "@tenson/metering";
import { Worker } from "bullmq";
import type { Redis } from "ioredis";

import {
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../lib/infra/bullmq";
import { logger } from "../../lib/infra/observability";
import { REDIS_KEY_PREFIXES } from "../../lib/redis/namespaces";

async function persist(db: Database, events: UsageEvent[]) {
  await db
    .insert(schema.usageEvents)
    .values(
      events.map((event) => ({
        ...event,
        quantity: BigInt(event.quantity),
        costMicroUsd: BigInt(event.costMicroUsd),
        estimatedCostMicroUsd: BigInt(event.estimatedCostMicroUsd),
        occurredAt: new Date(event.occurredAt),
      })),
    )
    .onConflictDoNothing({ target: schema.usageEvents.idempotencyKey });
}

// Acknowledge every job in a batch only after its shared insert commits.
function batchWriter(db: Database) {
  let batch: UsageEvent[] = [];
  let writing: Promise<void> | undefined;
  return (event: UsageEvent) => {
    batch.push(event);
    writing ??= new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        const events = batch;
        batch = [];
        writing = undefined;
        persist(db, events).then(resolve, reject);
      }, 10);
    });
    return writing;
  };
}

export function createMetering(db: Database, redis: Redis, queueRegistry: QueueRegistry) {
  const guard = createQuotaGuard(redis, REDIS_KEY_PREFIXES.metering);
  const queue = createManagedQueueHandle<UsageEvent>(redis, QUEUE_NAMES.METERING_INGEST, {
    queueRegistry,
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: true,
    },
  });
  const pending = new Set<Promise<void>>();
  const meter = createMeter(async (event) => {
    try {
      await queue.getQueue().add("usage", event);
    } catch (error) {
      logger.warn(
        { err: error, scope: "metering" },
        "Usage queue unavailable; persisting directly",
      );
      await persist(db, [event]);
    }
  });
  let worker: ReturnType<typeof wrapManagedWorker<UsageEvent>> | undefined;
  return {
    guard,
    record(usage: Parameters<typeof meter.record>[0]) {
      const task = meter
        .record(usage)
        .catch((err) => {
          logger.error({ err, scope: "metering" }, "Could not record usage");
        })
        .finally(() => pending.delete(task));
      pending.add(task);
    },
    startWorker() {
      if (!worker) {
        const write = batchWriter(db);
        queue.getQueue();
        const consumer = new Worker<UsageEvent>(queue.queueName, (job) => write(job.data), {
          connection: createBullMQConnectionOptions(redis),
          prefix: queue.prefix,
          concurrency: 32,
        });
        consumer.on("failed", (job, err) =>
          logger.error({ scope: "metering", jobId: job?.id, err }, "Could not persist usage event"),
        );
        worker = wrapManagedWorker(consumer, { logTag: "metering", queueName: queue.queueName });
      }
      return worker;
    },
    async close() {
      await guard.close();
      await Promise.all(pending);
      await worker?.close();
      await queue.close();
    },
  };
}
