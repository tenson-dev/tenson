import { agentRunSchema, type AgentRun } from "@tenson/agent/server";
import { type Database, schema } from "@tenson/db";
import { EXPORT_JOB_STATUSES, type ExportJobStatus } from "@tenson/shared";
import { DEFAULT_REGIONAL_PREFERENCES } from "@tenson/shared/i18n";
import { and, asc, eq, gt, inArray, isNull, notInArray } from "drizzle-orm";

import { createApiTranslator } from "../../lib/http/i18n";
import type { DatabaseTransaction } from "../authz/service";
import { type CoreDomainEventBus, exportCompleted, exportFailed } from "../domain-events/core";
import { type ExportJobsQueueHandle, exportQueueJobId } from "./queue";

export const ACTIVE_EXPORT_JOB_STATUSES = [
  EXPORT_JOB_STATUSES.PENDING,
  EXPORT_JOB_STATUSES.PROCESSING,
] as const;

const jobs = schema.sysExportJobs;
const RECONCILE_BATCH_SIZE = 64;

export type AgentExportJobListener = (
  run: AgentRun,
  jobId: number,
  status: "completed" | "failed",
) => Promise<void>;

export function createExportJobLifecycle(
  db: Database,
  queue: ExportJobsQueueHandle,
  domainEventBus: CoreDomainEventBus,
  onAgentExportJob?: AgentExportJobListener,
) {
  async function notify(
    {
      id,
      fileName,
      createdBy,
      queryParams,
    }: Pick<schema.ExportJobRow, "id" | "fileName" | "createdBy" | "queryParams">,
    status: "completed" | "failed",
    occurredAt: Date,
  ) {
    // Only publish committed outcomes. Filters and Agent Run details stay out of the event.
    const event = status === "completed" ? exportCompleted : exportFailed;
    await domainEventBus.publish(event.type, { id, fileName, createdBy, occurredAt });
    if (!queryParams.agentRun || !onAgentExportJob) return;
    const run = agentRunSchema.safeParse(queryParams.agentRun);
    if (run.success) await onAgentExportJob(run.data, id, status);
  }

  async function fail(
    id: number,
    reason: string,
    { expected, errorCode = null }: { expected?: ExportJobStatus; errorCode?: string | null } = {},
  ): Promise<void> {
    const finishedAt = new Date();
    const [failed] = await db
      .update(jobs)
      .set({
        status: EXPORT_JOB_STATUSES.FAILED,
        errorCode,
        errorMessage: reason.slice(0, 1000),
        finishedAt,
      })
      .where(
        and(
          eq(jobs.id, id),
          expected ? eq(jobs.status, expected) : inArray(jobs.status, ACTIVE_EXPORT_JOB_STATUSES),
        ),
      )
      .returning({
        id: jobs.id,
        fileName: jobs.fileName,
        createdBy: jobs.createdBy,
        queryParams: jobs.queryParams,
      });
    if (!failed) return;
    await notify(failed, "failed", finishedAt);
  }

  return {
    async accept(
      input: Pick<
        schema.NewExportJobRow,
        "bizType" | "fileName" | "queryParams" | "totalRows" | "createdBy"
      > & {
        preferences: NonNullable<schema.NewExportJobRow["preferences"]>;
      },
    ): Promise<schema.ExportJobRow> {
      // The row is the dispatch obligation. HTTP acceptance does not depend on a second write to Redis.
      const [accepted] = await db.insert(jobs).values(input).returning();
      if (!accepted) throw new Error("Failed to insert Export Job");
      return accepted;
    },

    async beginAttempt(id: number): Promise<schema.ExportJobRow | undefined> {
      const [row] = await db
        .update(jobs)
        .set({
          status: EXPORT_JOB_STATUSES.PROCESSING,
          errorMessage: null,
          finishedAt: null,
        })
        .where(
          and(
            eq(jobs.id, id),
            notInArray(jobs.status, [EXPORT_JOB_STATUSES.COMPLETED, EXPORT_JOB_STATUSES.EXPIRED]),
            // 技术故障可沿用队列重试，已选集合失效的任务不能因重复投递再次执行。
            isNull(jobs.errorCode),
          ),
        )
        .returning();
      return row;
    },

    async complete(
      tx: DatabaseTransaction,
      id: number,
      artifact: {
        fileId: number;
        totalRows: number;
        expiresAt: Date;
        finishedAt: Date;
      },
    ): Promise<void> {
      const [completed] = await tx
        .update(jobs)
        .set({ ...artifact, status: EXPORT_JOB_STATUSES.COMPLETED, errorMessage: null })
        .where(and(eq(jobs.id, id), eq(jobs.status, EXPORT_JOB_STATUSES.PROCESSING)))
        .returning({ id: jobs.id });
      if (!completed) throw new Error(`Export Job ${id} is no longer processing`);
    },

    fail,
    notify,

    async reconcile(signal: AbortSignal): Promise<void> {
      let lastId = 0;
      while (!signal.aborted) {
        const rows = await db
          .select({
            id: jobs.id,
            status: jobs.status,
            bizType: jobs.bizType,
            preferences: jobs.preferences,
          })
          .from(jobs)
          .where(and(gt(jobs.id, lastId), inArray(jobs.status, ACTIVE_EXPORT_JOB_STATUSES)))
          .orderBy(asc(jobs.id))
          .limit(RECONCILE_BATCH_SIZE);
        if (rows.length === 0 || signal.aborted) return;

        const transport = queue.getQueue();
        await Promise.all(
          rows.map(async (row) => {
            const state = await transport.getJobState(exportQueueJobId(row.id));
            if (signal.aborted) return;
            if (
              state === "unknown" &&
              row.status === EXPORT_JOB_STATUSES.PENDING &&
              row.preferences
            ) {
              const preferences = row.preferences;
              await db.transaction(async (tx) => {
                // Recheck before adding. A delayed dispatcher must never recreate a retired queue job.
                const [pending] = await tx
                  .select({ id: jobs.id })
                  .from(jobs)
                  .where(and(eq(jobs.id, row.id), eq(jobs.status, EXPORT_JOB_STATUSES.PENDING)))
                  .for("update", { skipLocked: true });
                if (pending)
                  await queue.enqueue({
                    exportJobId: row.id,
                    bizType: row.bizType,
                    ...preferences,
                  });
              });
              return;
            }
            if (state === "failed" || state === "completed" || state === "unknown") {
              const t = createApiTranslator(
                row.preferences?.locale ?? DEFAULT_REGIONAL_PREFERENCES.locale,
              );
              const message =
                row.status === EXPORT_JOB_STATUSES.PENDING && state === "unknown"
                  ? t("excel.jobEnqueueFailed")
                  : t("excel.jobFailed");
              await fail(row.id, message, { expected: row.status });
            }
          }),
        );
        if (rows.length < RECONCILE_BATCH_SIZE) return;
        lastId = rows.at(-1)!.id;
      }
    },
  };
}

export type ExportJobLifecycle = ReturnType<typeof createExportJobLifecycle>;
