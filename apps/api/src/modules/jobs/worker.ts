import { type Database, schema } from "@workspace/db";
import { JOB_LOG_STATUSES, type JobTriggerType, REDACTED_VALUE } from "@workspace/shared";
import { UnrecoverableError, Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import { extractPgErrorCode } from "../../lib/errors";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  QUEUE_NAMES,
  type ScheduledJobQueuePayload,
} from "./queue";
import type { JobHandlerRegistry } from "./registry";

const MAX_RESULT_SUMMARY_CHARS = 4_000;
const MAX_ERROR_STACK_CHARS = 16_000;

const INLINE_SECRET_PATTERN =
  /(\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie)\b\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;
const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi;

export function sanitizeJobLogText(raw: string, maxChars: number): string {
  const redacted = raw
    .replace(INLINE_SECRET_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(BEARER_TOKEN_PATTERN, `$1${REDACTED_VALUE}`);
  if (redacted.length <= maxChars) {
    return redacted;
  }
  return `${redacted.slice(0, maxChars)}\n... (已截断，共 ${redacted.length} 字符)`;
}

export interface JobFinalFailureEvent {
  readonly jobId: number;
  readonly jobName: string;
  readonly jobGroup: string;
  readonly handlerKey: string;
  readonly triggerType: JobTriggerType;
  readonly logId: number | null;
  readonly attemptsMade: number;
  readonly maxAttempts: number;
  readonly failedAt: string;
  readonly errorMessage: string;
  readonly errorStack: string;
}

export type JobFinalFailureCallback = (event: JobFinalFailureEvent) => Promise<void> | void;

export interface CreateScheduledJobsWorkerOptions {
  db: Database;
  redis: Redis;
  registry: JobHandlerRegistry;
  queueName?: string;
  prefix?: string;
  concurrency?: number;
  onFinalFailure?: JobFinalFailureCallback;
}

export interface ScheduledJobsWorkerHandle {
  readonly worker: Worker<ScheduledJobQueuePayload>;
  waitUntilReady: () => Promise<void>;
  /** Idempotently stops accepting new jobs and waits for in-flight executions to drain. */
  close: () => Promise<void>;
}

async function runWithTimeout<T>(
  timeoutMs: number | null,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  if (!timeoutMs || timeoutMs <= 0) {
    return task(controller.signal);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const timeoutError = new Error(`定时任务执行超时（超过 ${timeoutMs} ms）`);
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    return await Promise.race([task(controller.signal), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Decoupled BullMQ Worker pipeline executing both `SCHEDULED` and `MANUAL` Scheduled Jobs
 * strictly through the allowlisted handler registry, recording every run into `sys_job_logs`.
 */
export function createScheduledJobsWorker(
  options: CreateScheduledJobsWorkerOptions,
): ScheduledJobsWorkerHandle {
  const { db, redis, registry, onFinalFailure } = options;
  const queueName = options.queueName ?? QUEUE_NAMES.SCHEDULED_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;
  const concurrency = Math.max(1, options.concurrency ?? 4);

  const worker = new Worker<ScheduledJobQueuePayload>(
    queueName,
    async (bullJob) => {
      const { jobId, jobName, handlerKey, payload, triggerType, timeoutMs } = bullJob.data;
      const startedAt = new Date();
      const attemptNumber = bullJob.attemptsMade + 1;
      const maxAttempts = Math.max(1, bullJob.opts.attempts ?? 1);

      let logId: number | null = null;
      try {
        const [inserted] = await db
          .insert(schema.sysJobLogs)
          .values({
            jobId,
            handlerKey,
            triggerType,
            status: JOB_LOG_STATUSES.RUNNING,
            startedAt,
          })
          .returning({ id: schema.sysJobLogs.id });
        logId = inserted?.id ?? null;
      } catch (error) {
        // Parent job deleted concurrently while queued: drop without retrying.
        if (extractPgErrorCode(error) === "23503") {
          throw new UnrecoverableError(`Scheduled Job ${jobId} no longer exists`);
        }
        throw error;
      }

      try {
        const handler = registry.get(handlerKey);
        if (!handler) {
          throw new UnrecoverableError(`未注册的白名单处理器标识：${handlerKey}`);
        }

        let validatedPayload: Record<string, unknown>;
        try {
          validatedPayload = registry.validatePayload(handlerKey, payload) ?? {};
        } catch (validationError) {
          throw new UnrecoverableError(
            validationError instanceof Error
              ? validationError.message
              : "任务参数载荷未通过白名单 Schema 校验",
          );
        }

        const result = await runWithTimeout(timeoutMs, (signal) =>
          handler.execute(validatedPayload, {
            signal,
            jobId,
            jobName,
            triggerType,
            attempt: attemptNumber,
            db,
            redis,
          }),
        );

        const finishedAt = new Date();
        const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
        const summary = sanitizeJobLogText(
          result?.summary?.trim() || "执行成功",
          MAX_RESULT_SUMMARY_CHARS,
        );

        if (logId !== null) {
          await db
            .update(schema.sysJobLogs)
            .set({
              status: JOB_LOG_STATUSES.SUCCESS,
              durationMs,
              resultSummary: summary,
              finishedAt,
            })
            .where(eq(schema.sysJobLogs.id, logId));
        }

        return { logId, summary };
      } catch (error) {
        const finishedAt = new Date();
        const durationMs = Math.max(0, finishedAt.getTime() - startedAt.getTime());
        const rawMessage = error instanceof Error ? error.message : String(error);
        const rawStack = error instanceof Error ? (error.stack ?? rawMessage) : rawMessage;
        const sanitizedMessage = sanitizeJobLogText(rawMessage, MAX_RESULT_SUMMARY_CHARS);
        const sanitizedStack = sanitizeJobLogText(rawStack, MAX_ERROR_STACK_CHARS);

        if (logId !== null) {
          await db
            .update(schema.sysJobLogs)
            .set({
              status: JOB_LOG_STATUSES.FAILED,
              durationMs,
              resultSummary: sanitizedMessage,
              errorStack: sanitizedStack,
              finishedAt,
            })
            .where(eq(schema.sysJobLogs.id, logId))
            .catch((dbError) => {
              console.error("[jobs:worker] Failed to persist failure log", {
                jobId,
                logId,
                error: dbError instanceof Error ? dbError.message : String(dbError),
              });
            });
        }

        const isUnrecoverable = error instanceof UnrecoverableError;
        const isFinalFailure = isUnrecoverable || attemptNumber >= maxAttempts;

        if (isFinalFailure && onFinalFailure) {
          let jobGroup = "default";
          try {
            const [jobRow] = await db
              .select({ jobGroup: schema.sysJobs.jobGroup })
              .from(schema.sysJobs)
              .where(eq(schema.sysJobs.id, jobId))
              .limit(1);
            if (jobRow?.jobGroup) {
              jobGroup = jobRow.jobGroup;
            }
          } catch {
            // Keep fallback group name if job row lookup fails.
          }

          try {
            await onFinalFailure({
              jobId,
              jobName,
              jobGroup,
              handlerKey,
              triggerType,
              logId,
              attemptsMade: attemptNumber,
              maxAttempts,
              failedAt: finishedAt.toISOString(),
              errorMessage: sanitizedMessage,
              errorStack: sanitizedStack,
            });
          } catch (callbackError) {
            console.error("[jobs:worker] Final failure notification hook threw an error", {
              jobId,
              logId,
              error: callbackError instanceof Error ? callbackError.message : String(callbackError),
            });
          }
        }

        throw error;
      }
    },
    {
      connection: createBullMQConnectionOptions(redis),
      prefix,
      concurrency,
    },
  );

  worker.on("error", (error) => {
    console.error("[jobs:worker] Worker error", {
      queueName,
      error: error instanceof Error ? error.message : String(error),
    });
  });

  let closed = false;
  return {
    worker,
    async waitUntilReady() {
      await worker.waitUntilReady();
    },
    async close() {
      if (closed) return;
      closed = true;
      await worker.close();
    },
  };
}
