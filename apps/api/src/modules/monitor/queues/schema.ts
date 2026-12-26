import { z } from "@hono/zod-openapi";
import { MAX_QUEUE_RETRY_BATCH } from "@tenson/shared";

import { paginationQueryFields } from "../../../lib/http/list-query";
import { QUEUE_NAMES } from "../../../lib/infra/bullmq";

const queueName = z.enum(QUEUE_NAMES).openapi("QueueName");
const jobId = z.string().min(1).max(256);
const count = z.number().int().nonnegative();
const status = z.enum(["failed", "waiting", "active", "delayed"]);

export const queueParamsSchema = z.object({ queueName });
export const queueJobParamsSchema = queueParamsSchema.extend({ jobId });

const queueOverviewSchema = z
  .object({
    name: queueName,
    counts: z.object({
      waiting: count,
      active: count,
      delayed: count,
      failed: count,
      paused: count,
      completed: count,
    }),
    paused: z.boolean(),
    managementMode: z.enum(["redis_retained", "db_managed"]),
    allowRetryFailed: z.boolean(),
    allowPause: z.boolean(),
    relatedRoute: z.string().nullable(),
  })
  .openapi("QueueOverview");

export const queueListSchema = z.object({ items: z.array(queueOverviewSchema) });

const filters = z.strictObject({
  jobName: z.string().trim().min(1).max(128).optional(),
  errorKeyword: z.string().trim().min(1).max(200).optional(),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
  createdTo: z.iso.datetime({ offset: true }).optional(),
});

export const queueJobQuerySchema = z.object({
  ...paginationQueryFields(),
  status: status.optional(),
  ...filters.shape,
});

const queueJobSchema = z
  .object({
    jobId: z.string(),
    jobName: z.string(),
    status,
    attemptsMade: count,
    createdAt: z.string(),
    processedAt: z.string().nullable(),
    finishedAt: z.string().nullable(),
    failedReason: z.string().nullable(),
    stacktrace: z.array(z.string()),
    safeSummary: z.record(z.string(), z.union([z.string(), z.number()])),
  })
  .openapi("QueueJob");

export const queueJobListSchema = z
  .object({
    items: z.array(queueJobSchema),
    total: count,
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("QueueJobList");

export const retryQueueJobsSchema = z
  .union([
    z.strictObject({ jobIds: z.array(jobId).min(1).max(MAX_QUEUE_RETRY_BATCH) }),
    z.strictObject({ filters: filters.openapi("QueueJobFilters") }),
  ])
  .openapi("RetryQueueJobs");

export const retryResultSchema = z
  .object({
    retried: count,
    skipped: count,
    failed: count,
    truncated: z.boolean(),
  })
  .openapi("QueueRetryResult");

export const queuePauseSchema = z.object({ paused: z.boolean() });

export type QueueJobQuery = z.output<typeof queueJobQuerySchema>;
export type RetryQueueJobs = z.output<typeof retryQueueJobsSchema>;
export type QueueJobFilters = z.output<typeof filters>;
