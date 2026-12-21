import { type Database, schema, matchesKeyword } from "@tenson/db";
import {
  type AuthzSnapshot,
  type AgentJobPayload,
  AGENT_JOB_HANDLER,
  isBuiltinLogCleanupJob,
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  redactSensitiveData,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { defaultLocaleSetting } from "@tenson/shared/settings";
import { and, asc, desc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError, extractPgErrorCode } from "../../lib/errors";
import { createApiTranslator } from "../../lib/i18n";
import { logger } from "../../lib/observability";
import { timestampParam } from "../../lib/timestamp";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
import type { SettingsReader } from "../settings/reader";
import { authorizeAgentJob } from "./agent-access";
import {
  assertValidCronExpression,
  computeNextRunAt,
  previewCronExpression,
  validateCronExpression,
} from "./cron";
import type { ScheduledJobsQueueHandle } from "./queue";
import type { JobHandlerRegistry } from "./registry";
import type {
  CreateScheduledJobInput,
  JobLogDetailDto,
  JobLogItemDto,
  ListJobLogsInput,
  ListJobLogsDto,
  ListScheduledJobsInput,
  ScheduledJobItemDto,
  UpdateScheduledJobInput,
} from "./schema";
import { scheduledJobLockKey } from "./worker";

const JOB_LOG_BASE_SELECT = {
  id: schema.sysJobLogs.id,
  jobId: schema.sysJobLogs.jobId,
  jobName: schema.sysJobs.name,
  jobGroup: schema.sysJobs.jobGroup,
  handlerKey: schema.sysJobLogs.handlerKey,
  triggerType: schema.sysJobLogs.triggerType,
  status: schema.sysJobLogs.status,
  durationMs: schema.sysJobLogs.durationMs,
  resultSummary: schema.sysJobLogs.resultSummary,
  startedAt: schema.sysJobLogs.startedAt,
  finishedAt: schema.sysJobLogs.finishedAt,
} as const;

type JobLogListRow = Pick<schema.JobLogRow, "startedAt" | "finishedAt"> &
  Omit<JobLogItemDto, "startedAt" | "finishedAt">;

function serializeJobLogRow(row: JobLogListRow): JobLogItemDto {
  return {
    id: row.id,
    jobId: row.jobId,
    jobName: row.jobName ?? null,
    jobGroup: row.jobGroup ?? null,
    handlerKey: row.handlerKey,
    triggerType: row.triggerType,
    status: row.status,
    durationMs: row.durationMs,
    resultSummary: row.resultSummary,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

function toJobAuditSnapshot(row: schema.ScheduledJobRow) {
  return {
    id: row.id,
    name: row.name,
    jobGroup: row.jobGroup,
    handlerKey: row.handlerKey,
    cronExpression: row.cronExpression,
    payload:
      row.handlerKey === AGENT_JOB_HANDLER
        ? {
            agentSlug: row.payload?.agentSlug,
            serviceAccountId: row.payload?.serviceAccountId,
            channels: Object.entries((row.payload as AgentJobPayload).delivery ?? {})
              .filter(([, v]) => v.enabled)
              .map(([key]) => key),
          }
        : row.payload
          ? redactSensitiveData(row.payload)
          : null,
    status: row.status,
    retryAttempts: row.retryAttempts,
    timeoutMs: row.timeoutMs,
    remark: row.remark,
  };
}

export interface ReconcileSchedulersResult {
  upsertedCount: number;
  removedCount: number;
}

export interface RecoverStaleJobLogsOptions {
  readonly staleGraceMs?: number;
  readonly now?: Date;
}

export interface RecoverStaleJobLogsResult {
  readonly recoveredCount: number;
}

const DEFAULT_STALE_JOB_TIMEOUT_MS = 300_000;
const DEFAULT_STALE_JOB_GRACE_MS = 60_000;

export function createScheduledJobService(deps: {
  db: Database;
  redis?: Redis;
  settings?: SettingsReader;
  registry: JobHandlerRegistry;
  queueHandle: ScheduledJobsQueueHandle;
}) {
  const { db, redis, settings, registry, queueHandle } = deps;

  function resolveNextRunIso(row: schema.ScheduledJobRow): string | null {
    if (row.status !== SCHEDULED_JOB_STATUSES.ENABLED) {
      return null;
    }
    try {
      return computeNextRunAt(row.cronExpression).toISOString();
    } catch {
      return null;
    }
  }

  async function hydrateJobs(
    rows: schema.ScheduledJobRow[],
    handlers: ReturnType<JobHandlerRegistry["listDescriptors"]>,
  ): Promise<ScheduledJobItemDto[]> {
    const creatorIds = Array.from(
      new Set(rows.map((row) => row.createdBy).filter((id): id is string => Boolean(id))),
    );
    const creatorById = new Map<string, { name: string; archived: boolean }>();
    if (creatorIds.length > 0) {
      const creators = await db
        .select({
          id: schema.sysUsers.id,
          name: schema.sysUsers.name,
          archived: sql<boolean>`${schema.sysUsers.deletedAt} IS NOT NULL`,
        })
        .from(schema.sysUsers)
        .where(inArray(schema.sysUsers.id, creatorIds));
      for (const creator of creators) {
        creatorById.set(creator.id, {
          name: creator.name,
          archived: Boolean(creator.archived),
        });
      }
    }

    const handlersByKey = new Map(handlers.map((item) => [item.handlerKey, item]));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      jobGroup: row.jobGroup,
      handlerKey: row.handlerKey,
      builtinKey: row.builtinKey,
      handlerName: handlersByKey.get(row.handlerKey)?.name ?? null,
      cronExpression: row.cronExpression,
      payload: row.payload ?? null,
      status: row.status,
      retryAttempts: row.retryAttempts,
      timeoutMs: row.timeoutMs,
      nextRunAt: resolveNextRunIso(row),
      remark: row.remark,
      createdBy: row.createdBy,
      createdByName: row.createdBy ? (creatorById.get(row.createdBy)?.name ?? null) : null,
      createdByArchived: row.createdBy
        ? (creatorById.get(row.createdBy)?.archived ?? false)
        : false,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async function hydrateSingle(
    row: schema.ScheduledJobRow,
    locale: Locale,
  ): Promise<ScheduledJobItemDto> {
    const [dto] = await hydrateJobs([row], registry.listDescriptors(locale));
    if (!dto) {
      throw new Error("Failed to hydrate Scheduled Job row");
    }
    return dto;
  }

  async function syncJobFromAuthoritativeDb(
    jobId: number,
  ): Promise<"upserted" | "removed" | "noop"> {
    return db.transaction(async (tx) => {
      // API and Worker instances share this order, even after deleting the Scheduled Job row.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${"scheduled-job:" + jobId}, 0))`,
      );
      const [row] = await tx
        .select()
        .from(schema.sysJobs)
        .where(eq(schema.sysJobs.id, jobId))
        .limit(1);
      const removeScheduler = async (): Promise<"removed" | "noop"> =>
        (await queueHandle.removeJob(jobId)) ? "removed" : "noop";
      if (!row || row.status !== SCHEDULED_JOB_STATUSES.ENABLED) return removeScheduler();

      const cronCheck = validateCronExpression(row.cronExpression);
      if (!cronCheck.valid) {
        logger.warn(
          { scope: "[jobs:sync]", jobId: row.id, cronExpression: row.cronExpression },
          "[jobs:sync] Skipping scheduler sync for job with invalid cronExpression",
        );
        return removeScheduler();
      }

      let validatedPayload: Record<string, unknown> | null;
      try {
        validatedPayload = registry.validatePayload(row.handlerKey, row.payload);
      } catch (error) {
        logger.warn(
          { scope: "[jobs:sync]", jobId: row.id, handlerKey: row.handlerKey, err: error },
          "[jobs:sync] Skipping scheduler sync for job with invalid handler/payload",
        );
        return removeScheduler();
      }

      const changed = await queueHandle.upsertJob({
        ...row,
        cronExpression: cronCheck.normalized,
        payload: validatedPayload,
      });
      return changed ? "upserted" : "noop";
    });
  }

  async function finalizeJobMutation(
    before: schema.ScheduledJobRow | null,
    after: schema.ScheduledJobRow,
    locale: Locale,
  ): Promise<ScheduledJobItemDto> {
    await recordCommittedAuditDiff(
      { before: before ? toJobAuditSnapshot(before) : null, after: toJobAuditSnapshot(after) },
      before ? 200 : 201,
    );
    await syncJobFromAuthoritativeDb(after.id);
    return hydrateSingle(after, locale);
  }

  return {
    listHandlers(locale: Locale) {
      return { items: registry.listDescriptors(locale) };
    },

    previewCron(expression: string, countArg: number) {
      return previewCronExpression(expression, countArg);
    },

    async listOptions() {
      const { id, name, jobGroup } = schema.sysJobs;
      const items = await db
        .select({ id, name, jobGroup })
        .from(schema.sysJobs)
        .orderBy(asc(jobGroup), asc(name), asc(id));
      return { items };
    },

    async listJobs(input: ListScheduledJobsInput, locale: Locale) {
      const handlers = registry.listDescriptors(locale);
      const keyword = input.keyword?.trim().toLowerCase();
      const matchingKeys = keyword
        ? handlers
            .filter(({ name }) => name.toLowerCase().includes(keyword))
            .map(({ handlerKey }) => handlerKey)
        : [];
      const whereClause = and(
        or(
          matchesKeyword(
            input.keyword,
            schema.sysJobs.name,
            schema.sysJobs.jobGroup,
            schema.sysJobs.handlerKey,
            schema.sysJobs.remark,
          ),
          matchingKeys.length ? inArray(schema.sysJobs.handlerKey, matchingKeys) : undefined,
        ),
        input.jobGroup ? eq(schema.sysJobs.jobGroup, input.jobGroup) : undefined,
        input.status ? eq(schema.sysJobs.status, input.status) : undefined,
        input.handlerKey ? eq(schema.sysJobs.handlerKey, input.handlerKey) : undefined,
      );
      const order = input.sortOrder === "asc" ? asc : desc;
      const offset = (input.page - 1) * input.pageSize;

      const [total, rows] = await Promise.all([
        db.$count(schema.sysJobs, whereClause),
        db
          .select()
          .from(schema.sysJobs)
          .where(whereClause)
          .orderBy(order(schema.sysJobs[input.sortBy]), desc(schema.sysJobs.id))
          .limit(input.pageSize)
          .offset(offset),
      ]);

      return {
        items: await hydrateJobs(rows, handlers),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async createJob(
      input: CreateScheduledJobInput,
      actor: AuthzSnapshot,
      locale: Locale,
    ): Promise<ScheduledJobItemDto> {
      const normalizedCron = assertValidCronExpression(input.cronExpression);
      const validatedPayload = registry.validatePayload(input.handlerKey, input.payload ?? null);

      let created: schema.ScheduledJobRow | undefined;
      try {
        [created] = await db.transaction(async (tx) => {
          if (input.handlerKey === AGENT_JOB_HANDLER)
            await authorizeAgentJob(tx, actor, validatedPayload as AgentJobPayload, true);
          return tx
            .insert(schema.sysJobs)
            .values({
              name: input.name,
              jobGroup: input.jobGroup,
              handlerKey: input.handlerKey,
              cronExpression: normalizedCron,
              payload: validatedPayload,
              status: input.status,
              retryAttempts: input.retryAttempts,
              timeoutMs: input.timeoutMs ?? null,
              remark: input.remark ?? null,
              createdBy: actor.userId,
            })
            .returning();
        });
      } catch (error) {
        if (extractPgErrorCode(error) === "23505") {
          throw DomainError.conflict("errors.scheduledJobNameExists", { group: input.jobGroup });
        }
        throw error;
      }

      if (!created) {
        throw new Error("Failed to insert Scheduled Job");
      }

      return finalizeJobMutation(null, created, locale);
    },

    async updateJob(
      id: number,
      input: UpdateScheduledJobInput,
      locale: Locale,
      actor: AuthzSnapshot,
    ): Promise<ScheduledJobItemDto> {
      let existingRow: schema.ScheduledJobRow | undefined;
      let updatedRow: schema.ScheduledJobRow | undefined;
      let targetGroupForError = input.jobGroup;

      try {
        const txResult = await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(schema.sysJobs)
            .where(eq(schema.sysJobs.id, id))
            .for("update")
            .limit(1);
          if (!existing) {
            throw DomainError.notFound("errors.scheduledJobNotFound");
          }
          const nextIdentity = {
            name: input.name ?? existing.name,
            jobGroup: input.jobGroup ?? existing.jobGroup,
            handlerKey: input.handlerKey ?? existing.handlerKey,
          };
          targetGroupForError = nextIdentity.jobGroup;

          // Only the seeded job owns this identity. Other jobs can reuse its handler.
          if (
            isBuiltinLogCleanupJob(existing) &&
            (nextIdentity.name !== existing.name ||
              nextIdentity.jobGroup !== existing.jobGroup ||
              nextIdentity.handlerKey !== existing.handlerKey)
          ) {
            throw DomainError.conflict("errors.builtinLogJobIdentityLocked");
          }
          const nextCron =
            input.cronExpression !== undefined
              ? assertValidCronExpression(input.cronExpression)
              : existing.cronExpression;
          const nextRawPayload = input.payload !== undefined ? input.payload : existing.payload;
          const validatedPayload = registry.validatePayload(
            nextIdentity.handlerKey,
            nextRawPayload,
          );

          if (nextIdentity.handlerKey === AGENT_JOB_HANDLER)
            await authorizeAgentJob(tx, actor, validatedPayload as AgentJobPayload, true);
          const [updated] = await tx
            .update(schema.sysJobs)
            .set({
              ...nextIdentity,
              cronExpression: nextCron,
              payload: validatedPayload,
              status: input.status ?? existing.status,
              retryAttempts: input.retryAttempts ?? existing.retryAttempts,
              timeoutMs: input.timeoutMs !== undefined ? input.timeoutMs : existing.timeoutMs,
              remark: input.remark !== undefined ? input.remark : existing.remark,
              updatedAt: new Date(),
            })
            .where(eq(schema.sysJobs.id, id))
            .returning();

          if (!updated) {
            throw DomainError.notFound("errors.scheduledJobNotFound");
          }
          return { existing, updated };
        });

        existingRow = txResult.existing;
        updatedRow = txResult.updated;
      } catch (error) {
        if (extractPgErrorCode(error) === "23505") {
          throw DomainError.conflict("errors.scheduledJobNameExists", {
            group: targetGroupForError ?? "default",
          });
        }
        throw error;
      }

      return finalizeJobMutation(existingRow, updatedRow, locale);
    },

    async setJobStatus(
      id: number,
      status: ScheduledJobStatus,
      locale: Locale,
      actor: AuthzSnapshot,
    ): Promise<ScheduledJobItemDto> {
      const { existing, updated } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysJobs)
          .where(eq(schema.sysJobs.id, id))
          .for("update")
          .limit(1);
        if (!locked) {
          throw DomainError.notFound("errors.scheduledJobNotFound");
        }

        if (status === SCHEDULED_JOB_STATUSES.ENABLED) {
          assertValidCronExpression(locked.cronExpression);
          const validated = registry.validatePayload(locked.handlerKey, locked.payload);
          if (locked.handlerKey === AGENT_JOB_HANDLER)
            await authorizeAgentJob(tx, actor, validated as AgentJobPayload, true);
        }

        const [next] = await tx
          .update(schema.sysJobs)
          .set({
            status,
            updatedAt: new Date(),
          })
          .where(eq(schema.sysJobs.id, id))
          .returning();

        if (!next) {
          throw DomainError.notFound("errors.scheduledJobNotFound");
        }
        return { existing: locked, updated: next };
      });

      return finalizeJobMutation(existing, updated, locale);
    },

    async deleteJob(id: number) {
      const [deleted] = await db
        .delete(schema.sysJobs)
        .where(eq(schema.sysJobs.id, id))
        .returning();

      if (!deleted) {
        throw DomainError.notFound("errors.scheduledJobNotFound");
      }

      await recordCommittedAuditDiff({ before: toJobAuditSnapshot(deleted) });
      await syncJobFromAuthoritativeDb(deleted.id);
      return { deleted: true, id: deleted.id };
    },

    async triggerManualRun(id: number, locale: Locale, actor?: AuthzSnapshot) {
      const [job] = await db
        .select()
        .from(schema.sysJobs)
        .where(eq(schema.sysJobs.id, id))
        .limit(1);
      if (!job) {
        throw DomainError.notFound("errors.scheduledJobNotFound");
      }

      const validatedPayload = registry.validatePayload(job.handlerKey, job.payload);
      if (job.handlerKey === AGENT_JOB_HANDLER)
        await authorizeAgentJob(db, actor, validatedPayload as AgentJobPayload);
      const { bullJobId } = await queueHandle.enqueueManualRun(
        {
          ...job,
          payload: validatedPayload,
        },
        locale,
      );

      recordAuditDiff({
        meta: {
          jobId: job.id,
          name: job.name,
          jobGroup: job.jobGroup,
          handlerKey: job.handlerKey,
          triggerType: JOB_TRIGGER_TYPES.MANUAL,
          bullJobId,
        },
      });

      return {
        queued: true,
        jobId: job.id,
        bullJobId,
        triggerType: JOB_TRIGGER_TYPES.MANUAL,
      };
    },

    async listJobLogs(input: ListJobLogsInput): Promise<ListJobLogsDto> {
      const logs = schema.sysJobLogs;
      const whereClause = and(
        input.jobId !== undefined ? eq(logs.jobId, input.jobId) : undefined,
        input.handlerKey ? eq(logs.handlerKey, input.handlerKey) : undefined,
        input.triggerType ? eq(logs.triggerType, input.triggerType) : undefined,
        input.status ? eq(logs.status, input.status) : undefined,
        input.startedFrom ? gte(logs.startedAt, new Date(input.startedFrom)) : undefined,
        input.startedBefore ? lt(logs.startedAt, timestampParam(input.startedBefore)) : undefined,
        input.startedTo ? lte(logs.startedAt, new Date(input.startedTo)) : undefined,
        matchesKeyword(input.keyword, schema.sysJobs.name, logs.handlerKey, logs.resultSummary),
      );
      const offset = (input.page - 1) * input.pageSize;

      const matchingLogs = db
        .select({ id: schema.sysJobLogs.id })
        .from(schema.sysJobLogs)
        .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
        .where(whereClause)
        .as("matching_job_logs");
      const [total, rows] = await Promise.all([
        db.$count(matchingLogs),
        db
          .select(JOB_LOG_BASE_SELECT)
          .from(schema.sysJobLogs)
          .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
          .where(whereClause)
          .orderBy(desc(schema.sysJobLogs.startedAt), desc(schema.sysJobLogs.id))
          .limit(input.pageSize)
          .offset(offset),
      ]);

      return {
        items: rows.map(serializeJobLogRow),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getJobLogById(id: number): Promise<JobLogDetailDto> {
      const [row] = await db
        .select({
          ...JOB_LOG_BASE_SELECT,
          runId: schema.agentRuns.runId,
          threadId: schema.agentRuns.threadId,
          errorStack: schema.sysJobLogs.errorStack,
        })
        .from(schema.sysJobLogs)
        .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
        .leftJoin(schema.agentRuns, eq(schema.agentRuns.jobLogId, schema.sysJobLogs.id))
        .where(eq(schema.sysJobLogs.id, id))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("errors.jobLogNotFound");
      }

      return {
        ...serializeJobLogRow(row),
        runId: row.runId,
        threadId: row.threadId,
        errorStack: row.errorStack,
      };
    },

    /**
     * Idempotently reconciles PostgreSQL `sys_jobs` against Redis BullMQ Job Schedulers:
     * ensures the queue is registered, syncs every enabled valid job, and re-verifies each
     * candidate orphan scheduler against authoritative DB state to avoid TOCTOU races.
     */
    async reconcileSchedulers(signal?: AbortSignal): Promise<ReconcileSchedulersResult> {
      // Ensure the scheduled-jobs queue is instantiated and registered in QueueRegistry on startup.
      queueHandle.getQueue();

      const allJobs = await db.select({ id: schema.sysJobs.id }).from(schema.sysJobs);
      const syncedJobIds = new Set<number>();
      let upsertedCount = 0;
      let removedCount = 0;

      for (const { id } of allJobs) {
        signal?.throwIfAborted();
        const outcome = await syncJobFromAuthoritativeDb(id);
        syncedJobIds.add(id);
        if (outcome === "upserted") upsertedCount += 1;
        if (outcome === "removed") removedCount += 1;
      }

      const managedSchedulers = await queueHandle.listManagedSchedulers();
      for (const entry of managedSchedulers) {
        signal?.throwIfAborted();
        if (entry.jobId !== null && syncedJobIds.has(entry.jobId)) {
          continue;
        }
        if (entry.jobId !== null) {
          // Re-verify against authoritative DB inside per-job lock so jobs created mid-reconcile are preserved.
          const outcome = await syncJobFromAuthoritativeDb(entry.jobId);
          if (outcome === "upserted") upsertedCount += 1;
          if (outcome === "removed") removedCount += 1;
        } else {
          const removed = await entry.prune();
          if (removed) removedCount += 1;
        }
      }

      return { upsertedCount, removedCount };
    },

    /**
     * Recovers stale `running` Job Logs orphaned by a crashed worker process.
     * A running log is eligible once `startedAt + (job.timeoutMs ?? 300s) + staleGraceMs <= now`
     * and the job does not currently hold an active Redis execution lock within the double-grace ceiling.
     */
    async recoverStaleJobLogs(
      options: RecoverStaleJobLogsOptions = {},
    ): Promise<RecoverStaleJobLogsResult> {
      const now = options.now ?? new Date();
      const staleGraceMs = Math.max(0, options.staleGraceMs ?? DEFAULT_STALE_JOB_GRACE_MS);

      const runningLogs = await db
        .select({
          id: schema.sysJobLogs.id,
          jobId: schema.sysJobLogs.jobId,
          startedAt: schema.sysJobLogs.startedAt,
          timeoutMs: schema.sysJobs.timeoutMs,
        })
        .from(schema.sysJobLogs)
        .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
        .where(eq(schema.sysJobLogs.status, JOB_LOG_STATUSES.RUNNING));

      if (runningLogs.length === 0) {
        return { recoveredCount: 0 };
      }

      const locale = settings ? await settings.get(defaultLocaleSetting) : "zh-CN";
      const summary = createApiTranslator(locale)("jobLogs.staleRecovered");
      let recoveredCount = 0;

      for (const row of runningLogs) {
        const timeoutMs = row.timeoutMs ?? DEFAULT_STALE_JOB_TIMEOUT_MS;
        const staleDeadlineMs = row.startedAt.getTime() + timeoutMs + staleGraceMs;
        if (now.getTime() < staleDeadlineMs) {
          continue;
        }

        // Never recover a Job Log while a live worker still holds and renews the Redis distributed
        // lock for this Scheduled Job (e.g. a legitimately long-running untimed job). If the worker
        // crashes, its Redis lock TTL expires and recovery will safely reclaim the orphaned log.
        if (redis) {
          const lockAlive = await redis
            .exists(scheduledJobLockKey(row.jobId))
            .then((count) => count > 0)
            .catch(() => false);
          if (lockAlive) {
            continue;
          }
        }

        const durationMs = Math.max(0, now.getTime() - row.startedAt.getTime());
        const [updated] = await db
          .update(schema.sysJobLogs)
          .set({
            status: JOB_LOG_STATUSES.FAILED,
            durationMs,
            resultSummary: summary,
            errorStack: `Stale running Job Log recovered after exceeding timeout (${timeoutMs}ms) + grace (${staleGraceMs}ms)`,
            finishedAt: now,
          })
          .where(
            and(
              eq(schema.sysJobLogs.id, row.id),
              eq(schema.sysJobLogs.status, JOB_LOG_STATUSES.RUNNING),
            ),
          )
          .returning({ id: schema.sysJobLogs.id });

        if (updated) {
          recoveredCount += 1;
        }
      }

      return { recoveredCount };
    },
  };
}

export type ScheduledJobService = ReturnType<typeof createScheduledJobService>;
