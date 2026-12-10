import { type Database, schema } from "@workspace/db";
import {
  DEFAULT_JOB_GROUP,
  JOB_LOG_STATUSES,
  type JobTriggerType,
  redactSensitiveText,
} from "@workspace/shared";
import { DEFAULT_LOCALE, type Locale } from "@workspace/shared/i18n";
import { UnrecoverableError, Worker } from "bullmq";
import { eq } from "drizzle-orm";
import type { Redis } from "ioredis";

import { truncateText, withTimeout } from "../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  wrapManagedWorker,
} from "../../lib/bullmq";
import { extractPgErrorCode } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { captureApiException, logger } from "../../lib/observability";
import { type ConfigRuntimeReader, createConfigValues } from "../configs/values";
import {
  createFileStorageService,
  createUnconfiguredObjectStorageClient,
  type FileStorageService,
  type ObjectStorageClient,
} from "../storage";
import type { ScheduledJobQueuePayload } from "./queue";
import type { JobHandlerRegistry } from "./registry";

const MAX_RESULT_SUMMARY_CHARS = 4_000;
const MAX_ERROR_STACK_CHARS = 16_000;

export function sanitizeJobLogText(raw: string, maxChars: number): string {
  return truncateText(redactSensitiveText(raw), maxChars).text;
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
  objectStorage?: ObjectStorageClient;
  fileStorage?: FileStorageService;
  configReader?: ConfigRuntimeReader;
  queueName?: string;
  prefix?: string;
  concurrency?: number;
  locale?: Locale;
  onFinalFailure?: JobFinalFailureCallback;
}

export type ScheduledJobsWorkerHandle = ManagedWorkerHandle<ScheduledJobQueuePayload>;

/**
 * Decoupled BullMQ Worker pipeline executing both `SCHEDULED` and `MANUAL` Scheduled Jobs
 * strictly through the allowlisted handler registry, recording every run into `sys_job_logs`.
 */
export function createScheduledJobsWorker(
  options: CreateScheduledJobsWorkerOptions,
): ScheduledJobsWorkerHandle {
  const { db, redis, registry, onFinalFailure, locale: defaultLocale = DEFAULT_LOCALE } = options;
  const objectStorage = options.objectStorage ?? createUnconfiguredObjectStorageClient();
  const fileStorage =
    options.fileStorage ?? createFileStorageService({ db, storage: objectStorage });
  const configReader = options.configReader ?? createConfigValues(db, redis);
  const queueName = options.queueName ?? QUEUE_NAMES.SCHEDULED_JOBS;
  const prefix = options.prefix ?? BULLMQ_KEY_PREFIX;
  const concurrency = Math.max(1, options.concurrency ?? 4);

  const worker = new Worker<ScheduledJobQueuePayload>(
    queueName,
    async (bullJob) => {
      const { jobId, jobName, jobGroup, handlerKey, payload, triggerType, timeoutMs } =
        bullJob.data;
      // Manual runs carry the effective request Locale. Scheduled runs use the deployment default.
      const locale = bullJob.data.locale ?? defaultLocale;
      const t = createApiTranslator(locale);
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

        let formatTimeoutSummary: (() => string) | undefined;
        const result = await withTimeout(
          timeoutMs,
          (signal) =>
            handler.execute(validatedPayload, {
              signal,
              jobId,
              jobName,
              triggerType,
              attempt: attemptNumber,
              locale,
              db,
              redis,
              objectStorage,
              fileStorage,
              configReader,
              registerTimeoutSummary(formatProgress) {
                formatTimeoutSummary = formatProgress;
              },
            }),
          (ms) => {
            const message = t("jobLogs.timedOut", { milliseconds: ms });
            const summary = formatTimeoutSummary?.();
            return new Error(summary ? `${message}\n${summary}` : message);
          },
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
              logger.error(
                {
                  scope: "jobs:worker",
                  jobId,
                  logId,
                  err: dbError,
                },
                "[jobs:worker] Failed to persist failure log",
              );
            });
        }

        const isUnrecoverable = error instanceof UnrecoverableError;
        const isFinalFailure = isUnrecoverable || attemptNumber >= maxAttempts;

        if (isFinalFailure) {
          const normalizedGroup = jobGroup?.trim() || DEFAULT_JOB_GROUP;
          captureApiException(error, {
            scope: "jobs:worker",
            tags: {
              jobId: String(jobId),
              jobGroup: normalizedGroup,
              handlerKey,
              triggerType,
            },
            extra: {
              jobId,
              jobName,
              jobGroup: normalizedGroup,
              handlerKey,
              triggerType,
              logId,
              attemptsMade: attemptNumber,
              maxAttempts,
              failedAt: finishedAt.toISOString(),
              errorMessage: sanitizedMessage,
            },
          });
        }

        if (isFinalFailure && onFinalFailure) {
          try {
            await onFinalFailure({
              jobId,
              jobName,
              jobGroup: jobGroup?.trim() || DEFAULT_JOB_GROUP,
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
            logger.error(
              {
                scope: "jobs:worker",
                jobId,
                logId,
                err: callbackError,
              },
              "[jobs:worker] Final failure notification hook threw an error",
            );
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

  return wrapManagedWorker(worker, {
    logTag: "jobs:worker",
    queueName,
  });
}
