import { metrics } from "@opentelemetry/api";
import { type ConnectionOptions, type Job, type JobsOptions, Queue, type Worker } from "bullmq";
import type { Redis } from "ioredis";

import { REDIS_KEY_PREFIXES } from "../redis/namespaces";
import { logger } from "./observability";

/**
 * BullMQ prepends `${prefix}:` to every internal key, aligning cleanly with
 * `REDIS_KEY_PREFIXES.bull` (`"{bull}:"`) in the canonical Redis namespace registry.
 */
export const BULLMQ_KEY_PREFIX = REDIS_KEY_PREFIXES.bull.replace(/:$/, "");

export const QUEUE_NAMES = {
  SCHEDULED_JOBS: "scheduled-jobs",
  EXPORT_JOBS: "export-jobs",
  IMPORT_JOBS: "import-jobs",
  STORAGE_INSPECTIONS: "storage-inspections",
  FILE_SCANS: "file-scans",
  ATTACHMENT_PROBES: "attachment-probes",
  ATTACHMENT_TRANSCRIPTIONS: "attachment-transcriptions",
  MAIL: "mail",
  METERING_INGEST: "metering-ingest",
  KNOWLEDGE: "knowledge-index",
  AGENT_AUTOMATIONS: "agent-automations",
  AGENT_APPROVALS: "agent-approvals",
  AGENT_AUDIT: "agent-audit",
  AGENT_EVAL_DATASET_RUNS: "agent-eval-dataset-runs",
  AGENT_EVALUATION: "agent-evaluation",
  NOTIFICATION_DELIVERIES: "notification-deliveries",
  WEBHOOK_DELIVERIES: "webhook-deliveries",
} as const;

/**
 * Extracts BullMQ-compatible connection options (with `maxRetriesPerRequest: null`)
 * from an existing ioredis client without mutating the shared client instance.
 */
export function createBullMQConnectionOptions(redis: Redis): ConnectionOptions {
  const opts = redis.options;
  return {
    host: opts.host ?? "127.0.0.1",
    port: opts.port ?? 6379,
    ...(opts.username !== undefined ? { username: opts.username } : {}),
    ...(opts.password !== undefined ? { password: opts.password } : {}),
    ...(opts.db !== undefined ? { db: opts.db } : {}),
    ...(opts.tls !== undefined ? { tls: opts.tls } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

export interface QueueRegistry {
  register: (queue: Queue) => void;
  get: (name: string) => Queue | undefined;
  list: () => Queue[];
  onRegister: (listener: (queue: Queue) => void) => () => void;
  closeAll: () => Promise<void>;
}

/**
 * The background runtime owns closing each registered producer Queue once.
 */
export function createQueueRegistry(): QueueRegistry {
  const queues = new Map<string, Queue>();
  const listeners = new Set<(queue: Queue) => void>();

  return {
    register(queue: Queue) {
      queues.set(queue.name, queue);
      for (const listener of listeners) {
        listener(queue);
      }
    },
    get(name: string) {
      return queues.get(name);
    },
    list() {
      return Array.from(queues.values());
    },
    onRegister(listener: (queue: Queue) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async closeAll() {
      const instances = Array.from(queues.values());
      queues.clear();
      listeners.clear();
      await Promise.allSettled(instances.map((queue) => queue.close()));
    },
  };
}

export interface CreateBullMQQueueOptions {
  readonly prefix?: string;
  readonly queueRegistry?: QueueRegistry;
  readonly defaultJobOptions?: JobsOptions;
}

/**
 * Generic BullMQ Queue factory reusable across all background queues.
 * Automatically registers created queues into `queueRegistry` when provided.
 */
export function createBullMQQueue<TData = unknown>(
  redis: Redis,
  queueName: string,
  options?: CreateBullMQQueueOptions,
): Queue<TData> {
  const queue = new Queue<TData>(queueName, {
    // Producers participate in PostgreSQL-backed synchronization. A Redis outage must
    // reject their command rather than hold the synchronization indefinitely.
    connection: { ...createBullMQConnectionOptions(redis), maxRetriesPerRequest: 1 },
    prefix: options?.prefix ?? BULLMQ_KEY_PREFIX,
    defaultJobOptions: {
      removeOnComplete: 500,
      removeOnFail: 500,
      ...options?.defaultJobOptions,
    },
  });
  options?.queueRegistry?.register(queue);
  return queue;
}

export interface ManagedQueueHandle<TData = unknown> {
  readonly queueName: string;
  readonly prefix: string;
  getQueue: () => Queue<TData>;
  close: () => Promise<void>;
}

/**
 * Lazy-initialized Queue wrapper whose `close()` respects `queueRegistry` ownership:
 * if registered in a `QueueRegistry`, closing is deferred to `queueRegistry.closeAll()`.
 */
export function createManagedQueueHandle<TData = unknown>(
  redis: Redis,
  queueName: string,
  options?: CreateBullMQQueueOptions,
): ManagedQueueHandle<TData> {
  const prefix = options?.prefix ?? BULLMQ_KEY_PREFIX;
  let queueInstance: Queue<TData> | null = null;

  function getQueue(): Queue<TData> {
    if (!queueInstance) {
      queueInstance = createBullMQQueue<TData>(redis, queueName, {
        ...options,
        prefix,
      });
    }
    return queueInstance;
  }

  return {
    queueName,
    prefix,
    getQueue,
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

export interface ManagedWorkerHandle<TData = unknown> {
  readonly worker: Worker<TData>;
  waitUntilReady: () => Promise<void>;
  /** Idempotently stops accepting new jobs and waits for in-flight executions to drain. */
  close: () => Promise<void>;
}

/**
 * Wraps a BullMQ Worker with uniform error-event containment (preventing uncaught EventEmitter
 * crashes on transient Redis blips) and an idempotent `close()` promise.
 */
export function wrapManagedWorker<TData>(
  worker: Worker<TData>,
  meta: { readonly logTag: string; readonly queueName: string },
): ManagedWorkerHandle<TData> {
  const duration = metrics.getMeter("tenson.worker").createHistogram("bullmq.job.duration", {
    unit: "s",
    description: "BullMQ Worker execution time per attempt",
  });
  function recordDuration(job: Job<TData> | undefined, outcome: string) {
    if (job?.processedOn != null) {
      duration.record(Math.max(0, Date.now() - job.processedOn) / 1_000, {
        queue: meta.queueName,
        outcome,
      });
    }
  }
  worker.on("completed", (job) => recordDuration(job, "completed"));
  worker.on("failed", (job) => recordDuration(job, "failed"));

  worker.on("error", (error) => {
    logger.error(
      {
        scope: `[${meta.logTag}]`,
        queueName: meta.queueName,
        err: error,
      },
      `[${meta.logTag}] Worker error`,
    );
  });

  let closePromise: Promise<void> | null = null;
  return {
    worker,
    async waitUntilReady() {
      await worker.waitUntilReady();
    },
    close() {
      closePromise ??= worker.close();
      return closePromise;
    },
  };
}

/**
 * Tracks 1..N active BullMQ Worker handles inside a domain module so `close()` drains every
 * spawned worker cleanly and calling `handle.close()` manually deregisters it automatically.
 */
export function createManagedWorkerPool<TData>(): {
  track: (rawHandle: ManagedWorkerHandle<TData>) => ManagedWorkerHandle<TData>;
  drainAll: () => Promise<void>;
} {
  const activeWorkers = new Set<ManagedWorkerHandle<TData>>();

  return {
    track(rawHandle: ManagedWorkerHandle<TData>): ManagedWorkerHandle<TData> {
      const tracked: ManagedWorkerHandle<TData> = {
        worker: rawHandle.worker,
        waitUntilReady: () => rawHandle.waitUntilReady(),
        async close() {
          activeWorkers.delete(tracked);
          await rawHandle.close();
        },
      };
      activeWorkers.add(tracked);
      return tracked;
    },
    async drainAll(): Promise<void> {
      const workersToDrain = Array.from(activeWorkers);
      activeWorkers.clear();
      await Promise.allSettled(workersToDrain.map((worker) => worker.close()));
    },
  };
}
