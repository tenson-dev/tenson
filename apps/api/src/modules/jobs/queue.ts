import { isDeepStrictEqual } from "node:util";

import { JOB_TRIGGER_TYPES, type JobTriggerType } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";

import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  type CreateBullMQQueueOptions,
  createManagedQueueHandle,
  createQueueRegistry,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/infra/bullmq";
import { DEFAULT_JOB_TIMEZONE } from "../../lib/infra/cron";

export {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  type CreateBullMQQueueOptions,
  createQueueRegistry,
  QUEUE_NAMES,
  type QueueRegistry,
};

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
  locale?: Locale;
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

export interface ScheduledJobsQueueHandle {
  readonly queueName: string;
  readonly prefix: string;
  /** Lazily instantiates and registers the BullMQ Queue on first operational access. */
  getQueue: () => Queue<ScheduledJobQueuePayload>;
  upsertJob: (job: ScheduledJobSyncTarget) => Promise<boolean>;
  enqueueManualRun: (job: ScheduledJobSyncTarget, locale: Locale) => Promise<{ bullJobId: string }>;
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
  const managedQueue = createManagedQueueHandle<ScheduledJobQueuePayload>(redis, queueName, {
    prefix,
    queueRegistry: options?.queueRegistry,
  });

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
    queueName: managedQueue.queueName,
    prefix: managedQueue.prefix,
    getQueue: managedQueue.getQueue,

    async upsertJob(job: ScheduledJobSyncTarget): Promise<boolean> {
      const queue = managedQueue.getQueue();
      const id = formatJobSchedulerId(job.id);
      const data = buildQueuePayload(job, JOB_TRIGGER_TYPES.SCHEDULED);
      const attempts = Math.max(1, job.retryAttempts);
      const existing = await queue.getJobScheduler(id);
      // Reconciliation must leave an already correct scheduler's next tick alone.
      if (
        existing?.pattern === job.cronExpression &&
        existing.tz === DEFAULT_JOB_TIMEZONE &&
        existing.name === job.handlerKey &&
        existing.template?.opts?.attempts === attempts &&
        isDeepStrictEqual(existing.template.data, data)
      )
        return false;

      await queue.upsertJobScheduler(
        id,
        {
          pattern: job.cronExpression,
          tz: DEFAULT_JOB_TIMEZONE,
        },
        {
          name: job.handlerKey,
          data,
          opts: {
            attempts,
            backoff: { type: "exponential", delay: 2_000 },
          },
        },
      );
      return true;
    },

    async enqueueManualRun(
      job: ScheduledJobSyncTarget,
      locale: Locale,
    ): Promise<{ bullJobId: string }> {
      const queue = managedQueue.getQueue();
      const added = await queue.add(
        job.handlerKey,
        { ...buildQueuePayload(job, JOB_TRIGGER_TYPES.MANUAL), locale },
        {
          attempts: Math.max(1, job.retryAttempts),
          backoff: { type: "exponential", delay: 1_000 },
        },
      );
      return { bullJobId: String(added.id ?? "") };
    },

    async removeJob(jobId: number): Promise<boolean> {
      const queue = managedQueue.getQueue();
      return queue.removeJobScheduler(formatJobSchedulerId(jobId));
    },

    async hasScheduler(jobId: number): Promise<boolean> {
      const queue = managedQueue.getQueue();
      return (await queue.getJobScheduler(formatJobSchedulerId(jobId))) !== undefined;
    },

    async listManagedSchedulers(): Promise<ManagedSchedulerEntry[]> {
      const queue = managedQueue.getQueue();
      const schedulers = await queue.getJobSchedulers(0, -1, true);
      return schedulers
        .filter((entry) => entry.key.startsWith(JOB_SCHEDULER_ID_PREFIX))
        .map((entry) => ({
          jobId: parseJobIdFromSchedulerKey(entry.key),
          prune: () => queue.removeJobScheduler(entry.key),
        }));
    },

    close: managedQueue.close,
  };
}
