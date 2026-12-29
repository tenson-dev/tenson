import { MAX_QUEUE_RETRY_BATCH, redactSensitiveText } from "@tenson/shared";
import { ErrorCode, type Job, Queue } from "bullmq";
import type { Redis } from "ioredis";

import { DomainError } from "../../../lib/errors";
import { BULLMQ_KEY_PREFIX, QUEUE_NAMES } from "../../../lib/infra/bullmq";
import { logger } from "../../../lib/infra/observability";
import { recordAuditDiff } from "../../../middlewares/audit";
import { QUEUE_OPERATIONS_CATALOG as catalog, type QueueName } from "./catalog";
import type { QueueJobFilters, QueueJobQuery, RetryQueueJobs } from "./schema";

const PAGE_CHUNK = 100;
const DEFAULT_MAX_FILTERED_SCAN_JOBS = 2_000;
const ALL_STATUSES = ["failed", "waiting", "active", "delayed"] as const;
type JobStatus = (typeof ALL_STATUSES)[number];
type SelectedJob = { job: Job<unknown>; status: JobStatus };

function jobName(job: Job<unknown>) {
  return redactSensitiveText(job.name).slice(0, 256);
}

function failure(job: Job<unknown>) {
  return job.failedReason ? redactSensitiveText(job.failedReason).slice(0, 512) : null;
}

function matches(job: Job<unknown>, filters: QueueJobFilters) {
  // Search the exact public projection so keyword probes cannot reveal redacted values.
  return (
    (!filters.jobName || jobName(job).toLowerCase().includes(filters.jobName.toLowerCase())) &&
    (!filters.errorKeyword ||
      failure(job)?.toLowerCase().includes(filters.errorKeyword.toLowerCase())) &&
    (!filters.createdFrom || job.timestamp >= Date.parse(filters.createdFrom)) &&
    (!filters.createdTo || job.timestamp <= Date.parse(filters.createdTo))
  );
}

async function selectJobs(
  queue: Queue<unknown>,
  status: JobStatus | undefined,
  filters: QueueJobFilters,
  offset: number,
  limit: number,
  stopAfterPage = false,
  maxScanJobs = DEFAULT_MAX_FILTERED_SCAN_JOBS,
) {
  const buckets: readonly JobStatus[] = status
    ? [status]
    : filters.errorKeyword
      ? ["failed"]
      : ALL_STATUSES;
  const counts = await Promise.all(
    buckets.map(async (bucket) => ({
      status: bucket,
      count: await queue.getJobCountByTypes(bucket),
    })),
  );
  if (!Object.values(filters).some(Boolean)) {
    const total = counts.reduce((sum, entry) => sum + entry.count, 0);
    const jobs: SelectedJob[] = [];
    let cursor = 0;
    for (const entry of counts) {
      const bucketEnd = cursor + entry.count;
      if (bucketEnd > offset && jobs.length < limit) {
        const localStart = Math.max(0, offset - cursor);
        const remaining = limit - jobs.length;
        const localEnd = Math.min(entry.count - 1, localStart + remaining - 1);
        const slice = await queue.getJobs(entry.status, localStart, localEnd);
        for (const job of slice) jobs.push({ job, status: entry.status });
      }
      cursor = bucketEnd;
    }
    return { jobs, total };
  }

  // Keep at most one result page in memory and bound Redis scans under backlog.
  // Collect retry targets before mutating the failed set.
  const jobs: SelectedJob[] = [];
  let total = 0;
  let scanned = 0;
  for (const entry of counts) {
    for (let start = 0; start < entry.count && scanned < maxScanJobs; start += PAGE_CHUNK) {
      const remainingBudget = maxScanJobs - scanned;
      const end = Math.min(entry.count - 1, start + Math.min(PAGE_CHUNK, remainingBudget) - 1);
      const batch = await queue.getJobs(entry.status, start, end);
      scanned += batch.length;
      for (const job of batch) {
        if (!matches(job, filters)) continue;
        total++;
        if (total > offset && jobs.length < limit) jobs.push({ job, status: entry.status });
        if (stopAfterPage && total > limit) return { jobs, total };
      }
      if (batch.length === 0) break;
    }
  }
  return { jobs, total };
}

function requireRetry(name: QueueName) {
  if (!catalog[name].allowRetryFailed) throw DomainError.conflict("errors.queueRetryDenied");
}

async function retryFailed(job: Job<unknown> | undefined) {
  if (!job) throw DomainError.notFound("errors.queueJobNotFound");
  try {
    // BullMQ checks failed-set membership atomically, including races with another operator.
    await job.retry("failed");
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === ErrorCode.JobNotExist)
        throw DomainError.notFound("errors.queueJobNotFound");
      if (error.code === ErrorCode.JobNotInState)
        throw DomainError.conflict("errors.queueJobNotFailed");
    }
    throw error;
  }
}

export function createQueueMonitorService(
  redis: Redis,
  options?: { readonly maxFilteredScanJobs?: number },
) {
  const maxScanJobs = options?.maxFilteredScanJobs ?? DEFAULT_MAX_FILTERED_SCAN_JOBS;
  const queues = new Map<QueueName, Queue<unknown>>();

  function getQueue(name: QueueName) {
    let queue = queues.get(name);
    if (!queue) {
      // API-only processes have no Workers. These handles share Redis and never register as producers.
      queue = new Queue<unknown>(name, {
        connection: redis,
        prefix: BULLMQ_KEY_PREFIX,
        skipMetasUpdate: true,
      });
      queue.on("error", (err) => logger.warn({ err, queue: name }, "Queue monitoring failed"));
      queues.set(name, queue);
    }
    return queue;
  }

  async function overview(name: QueueName) {
    const queue = getQueue(name);
    const { managementMode, allowRetryFailed, allowPause, relatedRoute } = catalog[name];
    // BullMQ 6 pauses the queue without moving waiting jobs. Only count entries actually
    // present in the paused list, which isn't exposed by JobType.
    const [counts, pausedCount, paused] = await Promise.all([
      queue.getJobCounts("waiting", "active", "delayed", "failed", "completed"),
      redis.llen(queue.toKey("paused")),
      queue.isPaused(),
    ]);
    return {
      name,
      paused,
      managementMode,
      allowRetryFailed,
      allowPause,
      relatedRoute,
      counts: {
        waiting: counts.waiting!,
        active: counts.active!,
        delayed: counts.delayed!,
        failed: counts.failed!,
        completed: counts.completed!,
        paused: pausedCount,
      },
    };
  }

  return {
    async close() {
      await Promise.allSettled(Array.from(queues.values(), (queue) => queue.close()));
      queues.clear();
    },
    async list() {
      return { items: await Promise.all(Object.values(QUEUE_NAMES).map(overview)) };
    },
    async listJobs(name: QueueName, { page, pageSize, status, ...filters }: QueueJobQuery) {
      const { jobs, total } = await selectJobs(
        getQueue(name),
        status,
        filters,
        (page - 1) * pageSize,
        pageSize,
        false,
        maxScanJobs,
      );
      const items = jobs.map(({ job, status: jobStatus }) => ({
        jobId: job.id!,
        jobName: jobName(job),
        status: jobStatus,
        attemptsMade: job.attemptsMade,
        createdAt: new Date(job.timestamp).toISOString(),
        processedAt: job.processedOn == null ? null : new Date(job.processedOn).toISOString(),
        finishedAt: job.finishedOn == null ? null : new Date(job.finishedOn).toISOString(),
        failedReason: failure(job),
        stacktrace: (job.stacktrace ?? [])
          .slice(-3)
          .map((line) => redactSensitiveText(line).slice(0, 1024)),
        safeSummary: catalog[name].safeSummaryExtractor(job.data),
      }));
      return { items, total, page, pageSize };
    },
    async retry(name: QueueName, jobId: string) {
      requireRetry(name);
      await retryFailed(await getQueue(name).getJob(jobId));
      recordAuditDiff({ meta: { queueName: name, jobId } });
      return { retried: 1, skipped: 0, failed: 0, truncated: false };
    },
    async retryBatch(name: QueueName, input: RetryQueueJobs) {
      requireRetry(name);
      const queue = getQueue(name);
      const { jobs, total } =
        "jobIds" in input
          ? { jobs: [...new Set(input.jobIds)], total: input.jobIds.length }
          : await selectJobs(
              queue,
              "failed",
              input.filters,
              0,
              MAX_QUEUE_RETRY_BATCH,
              true,
              maxScanJobs,
            );
      const outcomes = await Promise.allSettled(
        jobs
          .slice(0, MAX_QUEUE_RETRY_BATCH)
          .map(async (target) =>
            retryFailed(typeof target === "string" ? await queue.getJob(target) : target.job),
          ),
      );
      const result = {
        retried: 0,
        skipped: 0,
        failed: 0,
        truncated: total > MAX_QUEUE_RETRY_BATCH,
      };
      for (const outcome of outcomes) {
        if (outcome.status === "fulfilled") result.retried++;
        else if (outcome.reason instanceof DomainError) result.skipped++;
        else result.failed++;
      }
      recordAuditDiff({
        meta: { queueName: name, selection: "jobIds" in input ? "ids" : "filters", ...result },
      });
      return result;
    },
    async setPaused(name: QueueName, paused: boolean) {
      if (!catalog[name].allowPause) throw DomainError.conflict("errors.queuePauseDenied");
      const queue = getQueue(name);
      if (paused) await queue.pause();
      else await queue.resume();
      recordAuditDiff({ meta: { queueName: name }, after: { paused } });
      return { paused };
    },
  };
}
