import { type Database, schema, toContainsLikePattern } from "@workspace/db";
import {
  redactSensitiveData,
  SCHEDULED_JOB_STATUSES,
  type ScheduledJobStatus,
} from "@workspace/shared";
import { and, asc, count, desc, eq, ilike, inArray, or, type SQL } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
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
  type ScheduledJobsQueueHandle,
} from "./queue";
import type { JobHandlerRegistry } from "./registry";
import type { ScheduledJobItemDto } from "./schema";

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: string; cause?: { code?: string } };
  return candidate.code === "23505" || candidate.cause?.code === "23505";
}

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

export interface ListScheduledJobsInput {
  page: number;
  pageSize: number;
  keyword?: string;
  jobGroup?: string;
  status?: ScheduledJobStatus;
  handlerKey?: string;
  sortBy: "id" | "name" | "updatedAt" | "createdAt";
  sortOrder: "asc" | "desc";
}

export interface CreateScheduledJobInput {
  name: string;
  jobGroup: string;
  handlerKey: string;
  cronExpression: string;
  payload?: Record<string, unknown> | null;
  status: ScheduledJobStatus;
  retryAttempts: number;
  timeoutMs?: number | null;
  remark?: string | null;
}

export interface UpdateScheduledJobInput {
  name?: string;
  jobGroup?: string;
  handlerKey?: string;
  cronExpression?: string;
  payload?: Record<string, unknown> | null;
  status?: ScheduledJobStatus;
  retryAttempts?: number;
  timeoutMs?: number | null;
  remark?: string | null;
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

  async function syncJobToScheduler(row: schema.ScheduledJobRow): Promise<void> {
    if (row.status === SCHEDULED_JOB_STATUSES.ENABLED) {
      await queueHandle.upsertJob(row);
    } else {
      await queueHandle.removeJob(row.id);
    }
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
        if (isUniqueConstraintError(error)) {
          throw DomainError.conflict(`分组「${input.jobGroup}」下已存在同名定时任务`);
        }
        throw error;
      }

      if (!created) {
        throw new Error("Failed to insert Scheduled Job");
      }

      // Post-commit BullMQ Job Scheduler synchronization
      await syncJobToScheduler(created);
      onAuditDiff?.({ after: toJobAuditSnapshot(created) });
      return hydrateSingle(created);
    },

    async updateJob(
      id: number,
      input: UpdateScheduledJobInput,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<ScheduledJobItemDto> {
      const [existing] = await db
        .select()
        .from(schema.sysJobs)
        .where(eq(schema.sysJobs.id, id))
        .limit(1);
      if (!existing) {
        throw DomainError.notFound("定时任务不存在");
      }

      const nextHandlerKey = input.handlerKey ?? existing.handlerKey;
      const nextCron =
        input.cronExpression !== undefined
          ? assertValidCronExpression(input.cronExpression)
          : existing.cronExpression;
      const nextRawPayload = input.payload !== undefined ? input.payload : existing.payload;
      const validatedPayload = registry.validatePayload(nextHandlerKey, nextRawPayload);

      let updated: schema.ScheduledJobRow | undefined;
      try {
        [updated] = await db.transaction(async (tx) => {
          return tx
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
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw DomainError.conflict(
            `分组「${input.jobGroup ?? existing.jobGroup}」下已存在同名定时任务`,
          );
        }
        throw error;
      }

      if (!updated) {
        throw DomainError.notFound("定时任务不存在");
      }

      // Post-commit BullMQ Job Scheduler synchronization
      await syncJobToScheduler(updated);
      onAuditDiff?.({
        before: toJobAuditSnapshot(existing),
        after: toJobAuditSnapshot(updated),
      });
      return hydrateSingle(updated);
    },

    async setJobStatus(
      id: number,
      status: ScheduledJobStatus,
      onAuditDiff?: AuditDiffRecorder,
    ): Promise<ScheduledJobItemDto> {
      const [existing] = await db
        .select()
        .from(schema.sysJobs)
        .where(eq(schema.sysJobs.id, id))
        .limit(1);
      if (!existing) {
        throw DomainError.notFound("定时任务不存在");
      }

      if (status === SCHEDULED_JOB_STATUSES.ENABLED) {
        assertValidCronExpression(existing.cronExpression);
        registry.validatePayload(existing.handlerKey, existing.payload);
      }

      const [updated] = await db.transaction(async (tx) => {
        return tx
          .update(schema.sysJobs)
          .set({
            status,
            updatedAt: new Date(),
          })
          .where(eq(schema.sysJobs.id, id))
          .returning();
      });

      if (!updated) {
        throw DomainError.notFound("定时任务不存在");
      }

      // Post-commit BullMQ Job Scheduler synchronization
      await syncJobToScheduler(updated);
      onAuditDiff?.({
        before: toJobAuditSnapshot(existing),
        after: toJobAuditSnapshot(updated),
      });
      return hydrateSingle(updated);
    },

    async deleteJob(id: number, onAuditDiff?: AuditDiffRecorder) {
      const [deleted] = await db.transaction(async (tx) => {
        return tx.delete(schema.sysJobs).where(eq(schema.sysJobs.id, id)).returning();
      });

      if (!deleted) {
        throw DomainError.notFound("定时任务不存在");
      }

      // Post-commit removal from BullMQ Job Scheduler
      await queueHandle.removeJob(deleted.id);
      onAuditDiff?.({ before: toJobAuditSnapshot(deleted) });
      return { deleted: true, id: deleted.id };
    },

    /**
     * Idempotently reconciles PostgreSQL `sys_jobs` against Redis BullMQ Job Schedulers:
     * upserts every enabled valid job and prunes paused or orphaned schedulers.
     */
    async reconcileSchedulers(): Promise<ReconcileSchedulersResult> {
      const allJobs = await db.select().from(schema.sysJobs);
      const activeSchedulerKeys = new Set<string>();
      let upsertedCount = 0;

      for (const job of allJobs) {
        if (job.status !== SCHEDULED_JOB_STATUSES.ENABLED) {
          continue;
        }
        if (!registry.has(job.handlerKey)) {
          console.warn("[jobs:reconcile] Skipping job with unregistered handlerKey", {
            jobId: job.id,
            handlerKey: job.handlerKey,
          });
          continue;
        }
        const cronCheck = validateCronExpression(job.cronExpression);
        if (!cronCheck.valid) {
          console.warn("[jobs:reconcile] Skipping job with invalid cronExpression", {
            jobId: job.id,
            cronExpression: job.cronExpression,
          });
          continue;
        }

        await queueHandle.upsertJob({
          ...job,
          cronExpression: cronCheck.normalized,
        });
        activeSchedulerKeys.add(formatJobSchedulerId(job.id));
        upsertedCount += 1;
      }

      const existingKeys = await queueHandle.listSchedulerKeys();
      let removedCount = 0;
      for (const key of existingKeys) {
        if (key.startsWith(JOB_SCHEDULER_ID_PREFIX) && !activeSchedulerKeys.has(key)) {
          const removed = await queueHandle.removeSchedulerByKey(key);
          if (removed) {
            removedCount += 1;
          }
        }
      }

      return { upsertedCount, removedCount };
    },
  };
}

export type ScheduledJobService = ReturnType<typeof createScheduledJobService>;
