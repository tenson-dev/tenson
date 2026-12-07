import { JOB_TRIGGER_TYPES, type JobTriggerType } from "@workspace/shared";
import { type ConnectionOptions, type JobsOptions, Queue } from "bullmq";
import type { Redis } from "ioredis";

import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import { DEFAULT_JOB_TIMEZONE } from "./cron";

/**
 * BullMQ prepends `${prefix}:` to every internal key, aligning cleanly with
 * `REDIS_KEY_PREFIXES.bull` (`"bull:"`) in the canonical Redis namespace registry.
 */
export const BULLMQ_KEY_PREFIX = REDIS_KEY_PREFIXES.bull.replace(/:$/, "");

export const QUEUE_NAMES = {
  SCHEDULED_JOBS: "scheduled-jobs",
  EXPORT_JOBS: "export-jobs",
} as const;

const JOB_SCHEDULER_ID_PREFIX = "scheduled-job:";

function formatJobSchedulerId(jobId: number): string {
  return `${JOB_SCHEDULER_ID_PREFIX}${jobId}`;
}

function parseJobIdFromSchedulerKey(schedulerKey: string): number | null {
  if (!schedulerKey.startsWith(JOB_SCHEDULER_ID_PREFIX)) {
    return null;
  }
  const raw = schedulerKey.slice(JOB_SCHEDULER_ID_PREFIX.length);
  if (!/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export interface ScheduledJobQueuePayload {
  jobId: number;
  jobName: string;
  jobGroup?: string;
  handlerKey: string;
  payload: Record<string, unknown> | null;
  triggerType: JobTriggerType;
  timeoutMs: number | null;
}

export interface ScheduledJobSyncTarget {
  id: number;
  name: string;
  jobGroup: string;
  handlerKey: string;
  cronExpression: string;
  payload: Record<string, unknown> | null;
  retryAttempts: number;
  timeoutMs: number | null;
}

export interface ManagedSchedulerEntry {
  readonly jobId: number | null;
  readonly prune: () => Promise<boolean>;
}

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
 * Shared BullMQ queue registry used by Scheduled Jobs (Spec 07), async Export Jobs (Spec 08),
 * and the Super Admin `@bull-board/hono` dashboard. Owns closing every registered Queue once.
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
  prefix?: string;
  queueRegistry?: QueueRegistry;
  defaultJobOptions?: JobsOptions;
}

/**
 * Generic BullMQ Queue factory reusable across Scheduled Jobs (Spec 07) and Export Jobs (Spec 08).
 * Automatically registers created queues into `queueRegistry` when provided.
 */
export function createBullMQQueue<TData = unknown>(
  redis: Redis,
  queueName: string,
  options?: CreateBullMQQueueOptions,
): Queue<TData> {
  const queue = new Queue<TData>(queueName, {
    connection: createBullMQConnectionOptions(redis),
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

export interface ScheduledJobsQueueHandle {
  readonly queueName: string;
  readonly prefix: string;
  /** Lazily instantiates and registers the BullMQ Queue on first operational access. */
  getQueue: () => Queue<ScheduledJobQueuePayload>;
  upsertJob: (job: ScheduledJobSyncTarget) => Promise<void>;
  enqueueManualRun: (job: ScheduledJobSyncTarget) => Promise<{ bullJobId: string }>;
  removeJob: (jobId: number) => Promise<boolean>;
  hasScheduler: (jobId: number) => Promise<boolean>;
  /** Lists all schedulers belonging to the managed `scheduled-job:*` namespace without leaking raw key strings. */
  listManagedSchedulers: () => Promise<ManagedSchedulerEntry[]>;
  close: () => Promise<void>;
}

export function createScheduledJobsQueueHandle(
  redis: Redis,
  options?: {
    queueName?: string;
    prefix?: string;
    queueRegistry?: QueueRegistry;
  },
): ScheduledJobsQueueHandle {
  const queueName = options?.queueName ?? QUEUE_NAMES.SCHEDULED_JOBS;
  const prefix = options?.prefix ?? BULLMQ_KEY_PREFIX;
  let queueInstance: Queue<ScheduledJobQueuePayload> | null = null;

  function getQueue(): Queue<ScheduledJobQueuePayload> {
    if (!queueInstance) {
      queueInstance = createBullMQQueue<ScheduledJobQueuePayload>(redis, queueName, {
        prefix,
        queueRegistry: options?.queueRegistry,
      });
    }
    return queueInstance;
  }

  function buildQueuePayload(
    job: ScheduledJobSyncTarget,
    triggerType: JobTriggerType,
  ): ScheduledJobQueuePayload {
    return {
      jobId: job.id,
      jobName: job.name,
      jobGroup: job.jobGroup,
      handlerKey: job.handlerKey,
      payload: job.payload ?? null,
      triggerType,
      timeoutMs: job.timeoutMs ?? null,
    };
  }

  return {
    queueName,
    prefix,
    getQueue,

    async upsertJob(job: ScheduledJobSyncTarget): Promise<void> {
      const queue = getQueue();
      await queue.upsertJobScheduler(
        formatJobSchedulerId(job.id),
        {
          pattern: job.cronExpression,
          tz: DEFAULT_JOB_TIMEZONE,
        },
        {
          name: job.handlerKey,
          data: buildQueuePayload(job, JOB_TRIGGER_TYPES.SCHEDULED),
          opts: {
            attempts: Math.max(1, job.retryAttempts),
            backoff: { type: "exponential", delay: 2_000 },
          },
        },
      );
    },

    async enqueueManualRun(job: ScheduledJobSyncTarget): Promise<{ bullJobId: string }> {
      const queue = getQueue();
      const added = await queue.add(
        job.handlerKey,
        buildQueuePayload(job, JOB_TRIGGER_TYPES.MANUAL),
        {
          attempts: Math.max(1, job.retryAttempts),
          backoff: { type: "exponential", delay: 1_000 },
        },
      );
      return { bullJobId: String(added.id ?? "") };
    },

    async removeJob(jobId: number): Promise<boolean> {
      const queue = getQueue();
      return queue.removeJobScheduler(formatJobSchedulerId(jobId));
    },

    async hasScheduler(jobId: number): Promise<boolean> {
      const queue = getQueue();
      const targetKey = formatJobSchedulerId(jobId);
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      return schedulers.some((entry) => entry.key === targetKey);
    },

    async listManagedSchedulers(): Promise<ManagedSchedulerEntry[]> {
      const queue = getQueue();
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      return schedulers
        .filter((entry) => entry.key.startsWith(JOB_SCHEDULER_ID_PREFIX))
        .map((entry) => ({
          jobId: parseJobIdFromSchedulerKey(entry.key),
          prune: () => queue.removeJobScheduler(entry.key),
        }));
    },

    async close(): Promise<void> {
      if (!queueInstance) return;
      const target = queueInstance;
      queueInstance = null;
      // When bound to a QueueRegistry, QueueRegistry.closeAll() is the sole owner of closing registered queues.
      if (!options?.queueRegistry) {
        await target.close();
      }
    },
  };
}
