import { type Database, schema } from "@tenson/db";
import { LOG_CLEANUP_BATCH_SIZE, LOG_CLEANUP_MAX_DELETE_PER_TABLE } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { agentRetentionDaysSettings } from "@tenson/shared/settings";
import { and, eq, inArray, isNotNull, lte, notExists, notInArray } from "drizzle-orm";
import { z } from "zod";

import { createApiTranslator } from "../../lib/i18n";
import { logger } from "../../lib/observability";
import { resolveStrictSettings, type SettingsReader } from "../settings/reader";
import type { ObjectStorageClient } from "../storage";
import { releaseMessageFiles } from "./attachments/references";

const MS_PER_DAY = 86_400_000;
const {
  agentEvaluations: evaluations,
  agentInterrupts: interrupts,
  agentMessages: snapshots,
  agentRuns: runs,
  agentThreads: threads,
} = schema;

export const cleanupExpiredAgentHistoryPayloadSchema = z.strictObject({
  dryRun: z.boolean().default(false),
  runsRetentionDays: agentRetentionDaysSettings.runs.schema.optional(),
  evaluationsRetentionDays: agentRetentionDaysSettings.evaluations.schema.optional(),
  archivedThreadsRetentionDays: agentRetentionDaysSettings.archivedThreads.schema.optional(),
  batchSize: z
    .number()
    .int()
    .min(LOG_CLEANUP_BATCH_SIZE.min)
    .max(LOG_CLEANUP_BATCH_SIZE.max)
    .optional(),
  maxDeletePerTable: z
    .number()
    .int()
    .min(LOG_CLEANUP_MAX_DELETE_PER_TABLE.min)
    .max(LOG_CLEANUP_MAX_DELETE_PER_TABLE.max)
    .optional(),
});

export interface AgentHistoryCleanupInput {
  readonly db: Database;
  readonly settings: SettingsReader;
  readonly objectStorage: ObjectStorageClient;
  readonly locale: Locale;
  readonly signal: AbortSignal;
  readonly payload: z.output<typeof cleanupExpiredAgentHistoryPayloadSchema>;
  readonly registerTimeoutSummary?: (formatProgress: () => string) => void;
}

export async function executeExpiredAgentHistoryCleanup(input: AgentHistoryCleanupInput) {
  const { db, settings, objectStorage, locale, signal, payload, registerTimeoutSummary } = input;
  const t = createApiTranslator(locale);
  const configured = await resolveStrictSettings(settings, agentRetentionDaysSettings);

  const runsDays = payload.runsRetentionDays ?? configured.runs;
  const evaluationsDays = payload.evaluationsRetentionDays ?? configured.evaluations;
  const archivedThreadsDays = payload.archivedThreadsRetentionDays ?? configured.archivedThreads;
  const batchSize = payload.batchSize ?? LOG_CLEANUP_BATCH_SIZE.defaultValue;
  const maxDelete = payload.maxDeletePerTable ?? LOG_CLEANUP_MAX_DELETE_PER_TABLE.defaultValue;
  const now = Date.now();

  let evaluationsCount = 0;
  let runsCount = 0;
  let archivedThreadsCount = 0;

  const formatSummary = () =>
    t(payload.dryRun ? "jobLogs.agentHistoryCleanupDryRun" : "jobLogs.agentHistoryCleanup", {
      runs: runsCount,
      evaluations: evaluationsCount,
      threads: archivedThreadsCount,
    });
  registerTimeoutSummary?.(formatSummary);

  // 1. Evaluations
  if (evaluationsDays > 0) {
    const cutoff = new Date(now - evaluationsDays * MS_PER_DAY);
    if (payload.dryRun) {
      evaluationsCount = await db.$count(evaluations, lte(evaluations.createdAt, cutoff));
    } else {
      while (evaluationsCount < maxDelete) {
        signal.throwIfAborted();
        const limit = Math.min(batchSize, maxDelete - evaluationsCount);
        const deleted = await db.transaction(async (tx) => {
          const due = await tx
            .select({ id: evaluations.id })
            .from(evaluations)
            .where(lte(evaluations.createdAt, cutoff))
            .orderBy(evaluations.createdAt, evaluations.id)
            .limit(limit)
            .for("update", { skipLocked: true });
          if (!due.length) return 0;
          await tx.delete(evaluations).where(
            inArray(
              evaluations.id,
              due.map((row) => row.id),
            ),
          );
          return due.length;
        });
        evaluationsCount += deleted;
        if (deleted < limit) break;
      }
    }
  }

  // 2. Terminal Agent Runs (and resolved/cancelled Interrupts)
  if (runsDays > 0) {
    const cutoffMs = now - runsDays * MS_PER_DAY;
    const eligibleRun = and(
      notInArray(runs.status, ["running", "interrupted"]),
      isNotNull(runs.finishedAt),
      lte(runs.finishedAt, cutoffMs),
    );
    if (payload.dryRun) {
      runsCount = await db.$count(runs, eligibleRun);
    } else {
      while (runsCount < maxDelete) {
        signal.throwIfAborted();
        const limit = Math.min(batchSize, maxDelete - runsCount);
        const deleted = await db.transaction(async (tx) => {
          const due = await tx
            .select({ runId: runs.runId })
            .from(runs)
            .where(eligibleRun)
            .orderBy(runs.finishedAt, runs.runId)
            .limit(limit)
            .for("update", { skipLocked: true });
          if (!due.length) return 0;
          const ids = due.map((row) => row.runId);
          await tx
            .delete(interrupts)
            .where(and(inArray(interrupts.runId, ids), notInArray(interrupts.status, ["pending"])));
          await tx.delete(runs).where(inArray(runs.runId, ids));
          return due.length;
        });
        runsCount += deleted;
        if (deleted < limit) break;
      }
    }
  }

  // 3. Archived Threads without active runs (plus attachment release & blob cleanup)
  if (archivedThreadsDays > 0) {
    const cutoff = new Date(now - archivedThreadsDays * MS_PER_DAY);
    const eligibleThread = and(
      isNotNull(threads.archivedAt),
      lte(threads.archivedAt, cutoff),
      notExists(
        db
          .select({ runId: runs.runId })
          .from(runs)
          .where(
            and(eq(runs.threadId, threads.id), inArray(runs.status, ["running", "interrupted"])),
          ),
      ),
    );
    if (payload.dryRun) {
      archivedThreadsCount = await db.$count(threads, eligibleThread);
    } else {
      while (archivedThreadsCount < maxDelete) {
        signal.throwIfAborted();
        const limit = Math.min(batchSize, maxDelete - archivedThreadsCount);
        const { deleted, blobKeys } = await db.transaction(async (tx) => {
          const due = await tx
            .select({ id: threads.id })
            .from(threads)
            .where(eligibleThread)
            .orderBy(threads.archivedAt, threads.id)
            .limit(limit)
            .for("update", { skipLocked: true });
          if (!due.length) return { deleted: 0, blobKeys: [] as string[] };
          const threadIds = due.map((row) => row.id);
          const messageRows = await tx
            .select({ blobs: snapshots.blobs })
            .from(snapshots)
            .where(inArray(snapshots.threadId, threadIds));
          const keys = messageRows.flatMap((row) => Object.values(row.blobs ?? {}));
          for (const threadId of threadIds) {
            await releaseMessageFiles(tx, threadId);
          }
          await tx.delete(threads).where(inArray(threads.id, threadIds));
          return { deleted: due.length, blobKeys: keys };
        });
        for (const key of blobKeys) {
          try {
            await objectStorage.deleteObject(key);
          } catch (error) {
            logger.warn(
              { scope: "agent:cleanup", key, err: error },
              "Failed to remove archived thread blob",
            );
          }
        }
        archivedThreadsCount += deleted;
        if (deleted < limit) break;
      }
    }
  }

  return { summary: formatSummary() };
}
