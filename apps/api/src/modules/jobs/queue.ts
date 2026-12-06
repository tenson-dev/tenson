import { JOB_TRIGGER_TYPES, type JobTriggerType } from "@workspace/shared";
import { type ConnectionOptions, Queue } from "bullmq";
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
} as const;

export const JOB_SCHEDULER_ID_PREFIX = "scheduled-job:";

export function formatJobSchedulerId(jobId: number): string {
  return `${JOB_SCHEDULER_ID_PREFIX}${jobId}`;
}

export interface ScheduledJobQueuePayload {
  jobId: number;
  jobName: string;
  handlerKey: string;
  payload: Record<string, unknown> | null;
  triggerType: JobTriggerType;
  timeoutMs: number | null;
}

export interface ScheduledJobSyncTarget {
  id: number;
  name: string;
  handlerKey: string;
  cronExpression: string;
  payload: Record<string, unknown> | null;
  retryAttempts: number;
  timeoutMs: number | null;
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
  closeAll: () => Promise<void>;
}

/**
 * Shared BullMQ queue registry used by Scheduled Jobs (Spec 07), async Export Jobs (Spec 08),
 * and the Super Admin `@bull-board/hono` dashboard.
 */
export function createQueueRegistry(): QueueRegistry {
  const queues = new Map<string, Queue>();

  return {
    register(queue: Queue) {
      queues.set(queue.name, queue);
    },
    get(name: string) {
      return queues.get(name);
    },
    list() {
      return Array.from(queues.values());
    },
    async closeAll() {
      const instances = Array.from(queues.values());
      queues.clear();
      await Promise.allSettled(instances.map((queue) => queue.close()));
    },
  };
}

export interface ScheduledJobsQueueHandle {
  readonly queueName: string;
  readonly prefix: string;
  /** Lazily instantiates the BullMQ Queue so static OpenAPI export never opens a Redis socket. */
  getQueue: () => Queue<ScheduledJobQueuePayload>;
  upsertJob: (job: ScheduledJobSyncTarget) => Promise<void>;
  removeJob: (jobId: number) => Promise<boolean>;
  listSchedulerKeys: () => Promise<string[]>;
  removeSchedulerByKey: (schedulerKey: string) => Promise<boolean>;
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
      queueInstance = new Queue<ScheduledJobQueuePayload>(queueName, {
        connection: createBullMQConnectionOptions(redis),
        prefix,
        defaultJobOptions: {
          removeOnComplete: 500,
          removeOnFail: 500,
        },
      });
      options?.queueRegistry?.register(queueInstance);
    }
    return queueInstance;
  }

  return {
    queueName,
    prefix,
    getQueue,

    async upsertJob(job: ScheduledJobSyncTarget): Promise<void> {
      const queue = getQueue();
      const schedulerId = formatJobSchedulerId(job.id);
      await queue.upsertJobScheduler(
        schedulerId,
        {
          pattern: job.cronExpression,
          tz: DEFAULT_JOB_TIMEZONE,
        },
        {
          name: job.handlerKey,
          data: {
            jobId: job.id,
            jobName: job.name,
            handlerKey: job.handlerKey,
            payload: job.payload ?? null,
            triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
            timeoutMs: job.timeoutMs ?? null,
          },
          opts: {
            attempts: Math.max(1, job.retryAttempts),
            backoff: { type: "exponential", delay: 2_000 },
            removeOnComplete: 500,
            removeOnFail: 500,
          },
        },
      );
    },

    async removeJob(jobId: number): Promise<boolean> {
      const queue = getQueue();
      return queue.removeJobScheduler(formatJobSchedulerId(jobId));
    },

    async listSchedulerKeys(): Promise<string[]> {
      const queue = getQueue();
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      return schedulers.map((entry) => entry.key);
    },

    async removeSchedulerByKey(schedulerKey: string): Promise<boolean> {
      const queue = getQueue();
      return queue.removeJobScheduler(schedulerKey);
    },

    async close(): Promise<void> {
      if (!queueInstance) return;
      const target = queueInstance;
      queueInstance = null;
      await target.close();
    },
  };
}
