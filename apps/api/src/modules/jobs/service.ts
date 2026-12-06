import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import {
  JOB_TRIGGER_TYPES,
  redactSensitiveData,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, type SQL } from "drizzle-orm";

import { DomainError, extractPgErrorCode } from "../../lib/errors";
import type { AuditDiffRecorder } from "../../middlewares/audit";
import {
  assertValidCronExpression,
  computeNextRunAt,
  DEFAULT_JOB_TIMEZONE,
  previewNextRuns,
  validateCronExpression,
} from "./cron";
import {
  formatJobSchedulerId,
  JOB_SCHEDULER_ID_PREFIX,
  parseJobIdFromSchedulerKey,
  type ScheduledJobsQueueHandle,
} from "./queue";
import type { JobHandlerRegistry } from "./registry";
import type {
  CreateScheduledJobInput,
  JobLogDetailDto,
  JobLogItemDto,
  ListJobLogsInput,
  ListScheduledJobsInput,
  ScheduledJobItemDto,
  UpdateScheduledJobInput,
} from "./schema";

function toJobAuditSnapshot(row: schema.ScheduledJobRow) {
  return {
    id: row.id,
    name: row.name,
    jobGroup: row.jobGroup,
    handlerKey: row.handlerKey,
    cronExpression: row.cronExpression,
    payload: row.payload ? redactSensitiveData(row.payload) : null,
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

export function createScheduledJobService(deps: {
  db: Database;
  registry: JobHandlerRegistry;
  queueHandle: ScheduledJobsQueueHandle;
}) {
  const { db, registry, queueHandle } = deps;
  const syncChainsByJobId = new Map<number, Promise<void>>();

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

  async function hydrateJobs(rows: schema.ScheduledJobRow[]): Promise<ScheduledJobItemDto[]> {
    const creatorIds = Array.from(
      new Set(rows.map((row) => row.createdBy).filter((id): id is string => Boolean(id))),
    );
    const creatorNameById = new Map<string, string>();
    if (creatorIds.length > 0) {
      const creators = await db
        .select({ id: schema.user.id, name: schema.user.name })
        .from(schema.user)
        .where(inArray(schema.user.id, creatorIds));
      for (const creator of creators) {
        creatorNameById.set(creator.id, creator.name);
      }
    }

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      jobGroup: row.jobGroup,
      handlerKey: row.handlerKey,
      handlerName: registry.get(row.handlerKey)?.name ?? null,
      cronExpression: row.cronExpression,
      payload: row.payload ?? null,
      status: row.status,
      retryAttempts: row.retryAttempts,
      timeoutMs: row.timeoutMs,
      nextRunAt: resolveNextRunIso(row),
      remark: row.remark,
      createdBy: row.createdBy,
      createdByName: row.createdBy ? (creatorNameById.get(row.createdBy) ?? null) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async function hydrateSingle(row: schema.ScheduledJobRow): Promise<ScheduledJobItemDto> {
    const [dto] = await hydrateJobs([row]);
    if (!dto) {
      throw new Error("Failed to hydrate Scheduled Job row");
    }
    return dto;
  }

  /**
   * Serializes post-commit BullMQ Job Scheduler synchronization per `jobId` and always
   * reconciles against the authoritative committed PostgreSQL row so concurrent
   * updates/pauses/deletes can never complete out of order in Redis.
   */
  async function syncJobFromAuthoritativeDb(
    jobId: number,
  ): Promise<"upserted" | "removed" | "noop"> {
    const previous = syncChainsByJobId.get(jobId) ?? Promise.resolve();
    let outcome: "upserted" | "removed" | "noop" = "noop";

    const current = previous
      .catch(() => undefined)
      .then(async () => {
        const [row] = await db
          .select()
          .from(schema.sysJobs)
          .where(eq(schema.sysJobs.id, jobId))
          .limit(1);

        if (!row || row.status !== SCHEDULED_JOB_STATUSES.ENABLED) {
          const removed = await queueHandle.removeJob(jobId);
          outcome = removed ? "removed" : "noop";
          return;
        }

        const cronCheck = validateCronExpression(row.cronExpression);
        if (!cronCheck.valid) {
          console.warn("[jobs:sync] Skipping scheduler sync for job with invalid cronExpression", {
            jobId: row.id,
            cronExpression: row.cronExpression,
          });
          const removed = await queueHandle.removeJob(jobId);
          outcome = removed ? "removed" : "noop";
          return;
        }

        let validatedPayload: Record<string, unknown> | null;
        try {
          validatedPayload = registry.validatePayload(row.handlerKey, row.payload);
        } catch (error) {
          console.warn("[jobs:sync] Skipping scheduler sync for job with invalid handler/payload", {
            jobId: row.id,
            handlerKey: row.handlerKey,
            error: error instanceof Error ? error.message : String(error),
          });
          const removed = await queueHandle.removeJob(jobId);
          outcome = removed ? "removed" : "noop";
          return;
        }

        await queueHandle.upsertJob({
          ...row,
          cronExpression: cronCheck.normalized,
          payload: validatedPayload,
        });
        outcome = "upserted";
      });

    syncChainsByJobId.set(jobId, current);
    try {
      await current;
      return outcome;
    } finally {
      if (syncChainsByJobId.get(jobId) === current) {
        syncChainsByJobId.delete(jobId);
      }
    }
  }

  async function finalizeJobMutation(
    before: schema.ScheduledJobRow | null,
    after: schema.ScheduledJobRow,
    onAuditDiff?: AuditDiffRecorder,
  ): Promise<ScheduledJobItemDto> {
    // Record committed DB diff immediately so Audit Log reflects persisted state even if Redis hiccups.
    onAuditDiff?.({
      ...(before ? { before: toJobAuditSnapshot(before) } : {}),
      after: toJobAuditSnapshot(after),
    });
    await syncJobFromAuthoritativeDb(after.id);
    return hydrateSingle(after);
  }

  return {
    listHandlers() {
      return { items: registry.listDescriptors() };
    },

    previewCron(expression: string, countArg: number) {
      const check = validateCronExpression(expression);
      if (!check.valid) {
        return {
          valid: false,
          normalized: null,
          timezone: DEFAULT_JOB_TIMEZONE,
          nextRuns: [],
          error: check.message,
        };
      }
      return {
        valid: true,
        normalized: check.normalized,
        timezone: DEFAULT_JOB_TIMEZONE,
        nextRuns: previewNextRuns(check.normalized, countArg),
        error: null,
      };
    },

    async listJobs(input: ListScheduledJobsInput) {
      const filters: SQL[] = [];
      if (input.keyword) {
        const pattern = toContainsLikePattern(input.keyword);
        const searchCondition = or(
          ilike(schema.sysJobs.name, pattern),
          ilike(schema.sysJobs.jobGroup, pattern),
          ilike(schema.sysJobs.handlerKey, pattern),
          ilike(schema.sysJobs.remark, pattern),
        );
        if (searchCondition) {
          filters.push(searchCondition);
        }
      }
      if (input.jobGroup) {
        filters.push(eq(schema.sysJobs.jobGroup, input.jobGroup));
      }
      if (input.status) {
        filters.push(eq(schema.sysJobs.status, input.status));
      }
      if (input.handlerKey) {
        filters.push(eq(schema.sysJobs.handlerKey, input.handlerKey));
      }

      const whereClause = filters.length > 0 ? and(...filters) : undefined;
      const sortColumn =
        input.sortBy === "id"
          ? schema.sysJobs.id
          : input.sortBy === "name"
            ? schema.sysJobs.name
            : input.sortBy === "createdAt"
              ? schema.sysJobs.createdAt
              : schema.sysJobs.updatedAt;
      const orderExpr = input.sortOrder === "asc" ? asc(sortColumn) : desc(sortColumn);
      const offset = (input.page - 1) * input.pageSize;

      const [totalRow, rows] = await Promise.all([
        db.select({ value: count() }).from(schema.sysJobs).where(whereClause),
        db
          .select()
          .from(schema.sysJobs)
          .where(whereClause)
          .orderBy(orderExpr, desc(schema.sysJobs.id))
          .limit(input.pageSize)
          .offset(offset),
      ]);

      return {
        items: await hydrateJobs(rows),
        total: Number(totalRow[0]?.value ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async createJob(
      input: CreateScheduledJobInput,
      actorUserId: string,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<ScheduledJobItemDto> {
      const normalizedCron = assertValidCronExpression(input.cronExpression);
      const validatedPayload = registry.validatePayload(input.handlerKey, input.payload ?? null);

      let created: schema.ScheduledJobRow | undefined;
      try {
        [created] = await db.transaction(async (tx) => {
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
              createdBy: actorUserId,
            })
            .returning();
        });
      } catch (error) {
        if (extractPgErrorCode(error) === "23505") {
          throw DomainError.conflict(`分组「${input.jobGroup}」下已存在同名定时任务`);
        }
        throw error;
      }

      if (!created) {
        throw new Error("Failed to insert Scheduled Job");
      }

      return finalizeJobMutation(null, created, onAuditDiff);
    },

    async updateJob(
      id: number,
      input: UpdateScheduledJobInput,
      onAuditDiff?: AuditDiffRecorder,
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
            throw DomainError.notFound("定时任务不存在");
          }
          targetGroupForError = input.jobGroup ?? existing.jobGroup;

          const nextHandlerKey = input.handlerKey ?? existing.handlerKey;
          const nextCron =
            input.cronExpression !== undefined
              ? assertValidCronExpression(input.cronExpression)
              : existing.cronExpression;
          const nextRawPayload = input.payload !== undefined ? input.payload : existing.payload;
          const validatedPayload = registry.validatePayload(nextHandlerKey, nextRawPayload);

          const [updated] = await tx
            .update(schema.sysJobs)
            .set({
              name: input.name ?? existing.name,
              jobGroup: input.jobGroup ?? existing.jobGroup,
              handlerKey: nextHandlerKey,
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
            throw DomainError.notFound("定时任务不存在");
          }
          return { existing, updated };
        });

        existingRow = txResult.existing;
        updatedRow = txResult.updated;
      } catch (error) {
        if (extractPgErrorCode(error) === "23505") {
          throw DomainError.conflict(
            `分组「${targetGroupForError ?? "default"}」下已存在同名定时任务`,
          );
        }
        throw error;
      }

      return finalizeJobMutation(existingRow, updatedRow, onAuditDiff);
    },

    async setJobStatus(
      id: number,
      status: ScheduledJobStatus,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<ScheduledJobItemDto> {
      const { existing, updated } = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(schema.sysJobs)
          .where(eq(schema.sysJobs.id, id))
          .for("update")
          .limit(1);
        if (!locked) {
          throw DomainError.notFound("定时任务不存在");
        }

        if (status === SCHEDULED_JOB_STATUSES.ENABLED) {
          assertValidCronExpression(locked.cronExpression);
          registry.validatePayload(locked.handlerKey, locked.payload);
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
          throw DomainError.notFound("定时任务不存在");
        }
        return { existing: locked, updated: next };
      });

      return finalizeJobMutation(existing, updated, onAuditDiff);
    },

    async deleteJob(id: number, onAuditDiff?: AuditDiffRecorder) {
      const [deleted] = await db.transaction(async (tx) => {
        return tx.delete(schema.sysJobs).where(eq(schema.sysJobs.id, id)).returning();
      });

      if (!deleted) {
        throw DomainError.notFound("定时任务不存在");
      }

      onAuditDiff?.({ before: toJobAuditSnapshot(deleted) });
      await syncJobFromAuthoritativeDb(deleted.id);
      return { deleted: true, id: deleted.id };
    },

    async triggerManualRun(id: number, onAuditDiff?: AuditDiffRecorder) {
      const [job] = await db
        .select()
        .from(schema.sysJobs)
        .where(eq(schema.sysJobs.id, id))
        .limit(1);
      if (!job) {
        throw DomainError.notFound("定时任务不存在");
      }

      const validatedPayload = registry.validatePayload(job.handlerKey, job.payload);
      const { bullJobId } = await queueHandle.enqueueManualRun({
        ...job,
        payload: validatedPayload,
      });

      onAuditDiff?.({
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

    async listJobLogs(input: ListJobLogsInput): Promise<{
      items: JobLogItemDto[];
      total: number;
      page: number;
      pageSize: number;
    }> {
      const filters: SQL[] = [];
      if (input.jobId !== undefined) {
        filters.push(eq(schema.sysJobLogs.jobId, input.jobId));
      }
      if (input.handlerKey) {
        filters.push(eq(schema.sysJobLogs.handlerKey, input.handlerKey));
      }
      if (input.triggerType) {
        filters.push(eq(schema.sysJobLogs.triggerType, input.triggerType));
      }
      if (input.status) {
        filters.push(eq(schema.sysJobLogs.status, input.status));
      }
      if (input.startedFrom) {
        filters.push(gte(schema.sysJobLogs.startedAt, new Date(input.startedFrom)));
      }
      if (input.startedTo) {
        filters.push(lte(schema.sysJobLogs.startedAt, new Date(input.startedTo)));
      }
      if (input.keyword) {
        const pattern = toContainsLikePattern(input.keyword);
        const searchCondition = or(
          ilike(schema.sysJobs.name, pattern),
          ilike(schema.sysJobLogs.handlerKey, pattern),
          ilike(schema.sysJobLogs.resultSummary, pattern),
        );
        if (searchCondition) {
          filters.push(searchCondition);
        }
      }

      const whereClause = filters.length > 0 ? and(...filters) : undefined;
      const offset = (input.page - 1) * input.pageSize;

      const [totalRows, rows] = await Promise.all([
        db
          .select({ value: count() })
          .from(schema.sysJobLogs)
          .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
          .where(whereClause),
        db
          .select({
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
          })
          .from(schema.sysJobLogs)
          .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
          .where(whereClause)
          .orderBy(desc(schema.sysJobLogs.startedAt), desc(schema.sysJobLogs.id))
          .limit(input.pageSize)
          .offset(offset),
      ]);

      return {
        items: rows.map((row) => ({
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
        })),
        total: Number(totalRows[0]?.value ?? 0),
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getJobLogById(id: number): Promise<JobLogDetailDto> {
      const [row] = await db
        .select({
          id: schema.sysJobLogs.id,
          jobId: schema.sysJobLogs.jobId,
          jobName: schema.sysJobs.name,
          jobGroup: schema.sysJobs.jobGroup,
          handlerKey: schema.sysJobLogs.handlerKey,
          triggerType: schema.sysJobLogs.triggerType,
          status: schema.sysJobLogs.status,
          durationMs: schema.sysJobLogs.durationMs,
          resultSummary: schema.sysJobLogs.resultSummary,
          errorStack: schema.sysJobLogs.errorStack,
          startedAt: schema.sysJobLogs.startedAt,
          finishedAt: schema.sysJobLogs.finishedAt,
        })
        .from(schema.sysJobLogs)
        .leftJoin(schema.sysJobs, eq(schema.sysJobLogs.jobId, schema.sysJobs.id))
        .where(eq(schema.sysJobLogs.id, id))
        .limit(1);

      if (!row) {
        throw DomainError.notFound("任务执行日志不存在");
      }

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
        errorStack: row.errorStack,
        startedAt: row.startedAt.toISOString(),
        finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      };
    },

    /**
     * Idempotently reconciles PostgreSQL `sys_jobs` against Redis BullMQ Job Schedulers:
     * ensures the queue is registered, syncs every enabled valid job, and re-verifies each
     * candidate orphan scheduler against authoritative DB state to avoid TOCTOU races.
     */
    async reconcileSchedulers(): Promise<ReconcileSchedulersResult> {
      // Ensure the scheduled-jobs queue is instantiated and registered in QueueRegistry on startup.
      queueHandle.getQueue();

      const allJobs = await db.select({ id: schema.sysJobs.id }).from(schema.sysJobs);
      const syncedKeys = new Set<string>();
      let upsertedCount = 0;
      let removedCount = 0;

      for (const { id } of allJobs) {
        const outcome = await syncJobFromAuthoritativeDb(id);
        syncedKeys.add(formatJobSchedulerId(id));
        if (outcome === "upserted") upsertedCount += 1;
        if (outcome === "removed") removedCount += 1;
      }

      const existingKeys = await queueHandle.listSchedulerKeys();
      for (const key of existingKeys) {
        if (!key.startsWith(JOB_SCHEDULER_ID_PREFIX) || syncedKeys.has(key)) {
          continue;
        }
        const parsedId = parseJobIdFromSchedulerKey(key);
        if (parsedId !== null) {
          // Re-verify against authoritative DB inside per-job lock so jobs created mid-reconcile are preserved.
          const outcome = await syncJobFromAuthoritativeDb(parsedId);
          if (outcome === "upserted") upsertedCount += 1;
          if (outcome === "removed") removedCount += 1;
        } else {
          const removed = await queueHandle.removeSchedulerByKey(key);
          if (removed) removedCount += 1;
        }
      }

      return { upsertedCount, removedCount };
    },
  };
}

export type ScheduledJobService = ReturnType<typeof createScheduledJobService>;
