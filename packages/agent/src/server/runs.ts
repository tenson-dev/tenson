import { isRunStatus } from "@tanstack/ai";
import type { RunRecord, RunStore } from "@tanstack/ai-persistence";
import { schema } from "@workspace/db";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";

import type { StoreOptions } from "./persistence";

const runs = schema.agentRuns;
function record({
  runId,
  threadId,
  status,
  startedAt,
  finishedAt,
  details,
}: typeof runs.$inferSelect): RunRecord {
  if (!isRunStatus(status)) throw new Error("Invalid run status");
  return {
    ...(details as Partial<RunRecord>),
    runId,
    threadId,
    status,
    startedAt,
    ...(finishedAt !== null && { finishedAt }),
  };
}

export function createRunStore(
  { db, redis, prefix, traceId }: StoreOptions,
  ensure: (id: string) => Promise<void>,
  owner: SQL,
): RunStore {
  const owned = inArray(
    runs.threadId,
    db.select({ id: schema.agentThreads.id }).from(schema.agentThreads).where(owner),
  );
  const active = (id: string) => `${prefix}active:${id}`;
  async function index(row: RunRecord) {
    const key = active(row.threadId);
    if (row.status === "running")
      await redis.multi().zadd(key, row.startedAt, row.runId).expire(key, 600).exec();
    else await redis.zrem(key, row.runId);
  }
  async function get(id: string) {
    const [row] = await db
      .select()
      .from(runs)
      .where(and(owned, eq(runs.runId, id)));
    return row ? record(row) : null;
  }
  async function list(condition: SQL) {
    return (await db.select().from(runs).where(and(owned, condition)).orderBy(runs.startedAt)).map(
      record,
    );
  }
  return {
    get,
    async createOrResume({ runId, threadId, startedAt, status = "running", ...details }) {
      // The persisted link wins on resume, regardless of the incoming threadId.
      const existing = await get(runId);
      if (existing) {
        await index(existing);
        return existing;
      }
      await ensure(threadId);
      const [row] = await db
        .insert(runs)
        .values({
          runId,
          threadId,
          startedAt,
          status,
          traceId,
          parentRunId: details.parentRunId,
          details,
        })
        .onConflictDoNothing()
        .returning();
      const result = row ? record(row) : await get(runId);
      if (!result) throw new Error("Run not available to this owner");
      await index(result);
      return result;
    },
    async update(runId, patch) {
      const { status, finishedAt, ...details } = patch;
      const cleared = Object.keys(details).filter(
        (key) => details[key as keyof typeof details] === undefined,
      );
      const [row] = await db
        .update(runs)
        .set({
          status,
          finishedAt: Object.hasOwn(patch, "finishedAt") ? (finishedAt ?? null) : undefined,
          details: sql`(${runs.details} || ${JSON.stringify(details)}::jsonb) - ${sql.param(cleared)}::text[]`,
        })
        .where(and(owned, eq(runs.runId, runId)))
        .returning();
      if (row) await index(record(row));
    },
    listByThread: (id) => list(eq(runs.threadId, id)),
    listByParentRun: (id) => list(eq(runs.parentRunId, id)),
    listReclaimable: ({ now, ttlMs }) =>
      list(
        and(
          eq(runs.status, "running"),
          sql`(${runs.details}->>'detachedSince')::bigint <= ${now - ttlMs}`,
        )!,
      ),
    async findActiveRun(id) {
      const [candidate] = await redis.zrevrange(active(id), 0, 0);
      if (candidate) {
        const run = await get(candidate);
        if (run?.threadId === id && run.status === "running") return run;
      }
      const [row] = await db
        .select()
        .from(runs)
        .where(and(owned, eq(runs.threadId, id), eq(runs.status, "running")))
        .orderBy(desc(runs.startedAt))
        .limit(1);
      return row ? record(row) : null;
    },
  };
}
