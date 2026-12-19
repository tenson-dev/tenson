import { isRunStatus } from "@tanstack/ai";
import type { RunRecord, RunStore } from "@tanstack/ai-persistence";
import { schema } from "@workspace/db";
import { and, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";

import { finishDelivery, THREAD_LEASE_SECONDS, ThreadBusyError, threadLocks } from "./delivery";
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
        .where(
          and(
            owned,
            eq(runs.runId, runId),
            // SDK stores may update generic runs. A chat producer cannot revise
            // a terminal reservation, even if its old process wakes up later.
            sql`(NOT (${runs.details} ? 'reserved') OR ${runs.status} = 'running')`,
          ),
        )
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

type RecoveryOptions = Pick<StoreOptions, "db" | "redis" | "prefix" | "onError">;
type Reservation = Pick<RunRecord, "runId" | "threadId" | "startedAt">;

function liveReservation(run: Reservation) {
  return and(
    eq(runs.threadId, run.threadId),
    eq(runs.runId, run.runId),
    eq(runs.startedAt, run.startedAt),
    eq(runs.status, "running"),
  );
}

// After the first approval passes its guard, a crash leaves the outcome
// unknown. Record that boundary durably before letting the write run.
export async function markApprovalDispatched(db: StoreOptions["db"], run: Reservation) {
  const [claimed] = await db
    .update(runs)
    .set({ details: sql`${runs.details} - 'claimAt'` })
    .where(liveReservation(run))
    .returning({ id: runs.runId });
  if (!claimed) throw new ThreadBusyError();
}

// The SDK may already have persisted completion or an approval interrupt. A
// late failure can only finish the exact reservation still owned by this run.
export async function finishReservation(
  { db, redis, prefix, owner }: RecoveryOptions & Pick<StoreOptions, "owner">,
  run: Reservation,
  status: "failed" | "aborted",
) {
  const retired = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(runs)
      .set({ status, finishedAt: Date.now() })
      .where(liveReservation(run))
      .returning({
        parent: runs.parentRunId,
        claimAt: sql<string | null>`${runs.details}->>'claimAt'`,
      });
    if (row?.parent && row.claimAt) {
      const interrupts = schema.agentInterrupts;
      await tx
        .update(interrupts)
        .set({
          decidedAt: null,
          approverId: null,
          idempotencyKey: null,
          decision: null,
          decisionReason: null,
          editedArgs: null,
        })
        .where(
          and(
            eq(interrupts.threadId, run.threadId),
            eq(interrupts.runId, row.parent),
            eq(interrupts.status, "pending"),
            eq(interrupts.decidedAt, new Date(row.claimAt)),
          ),
        );
    }
    return row;
  });
  if (retired) {
    await Promise.all([
      redis.zrem(`${prefix}active:${run.threadId}`, run.runId),
      finishDelivery(redis, prefix, owner, run),
    ]);
  }
}

const expiredBefore = () => Date.now() - THREAD_LEASE_SECONDS * 1000;

function candidates({ db }: RecoveryOptions, threadId?: string, expiredOnly = true) {
  const threads = schema.agentThreads;
  return db
    .select({
      owner: { userId: threads.userId, agentId: threads.agentId, apiKeyId: threads.apiKeyId },
      run: { threadId: runs.threadId, runId: runs.runId, startedAt: runs.startedAt },
    })
    .from(runs)
    .innerJoin(threads, eq(threads.id, runs.threadId))
    .where(
      and(
        eq(runs.status, "running"),
        threadId ? eq(runs.threadId, threadId) : undefined,
        expiredOnly ? lt(runs.startedAt, expiredBefore()) : undefined,
      ),
    )
    .orderBy(runs.startedAt)
    .limit(100);
}

// The caller already holds this thread's lease. Never try to take it again.
export async function requireIdleThread(options: RecoveryOptions, threadId: string) {
  const active = await candidates(options, threadId, false);
  for (const { owner, run } of active) {
    if (run.startedAt >= expiredBefore()) throw new ThreadBusyError();
    await finishReservation({ ...options, owner }, run, "failed");
  }
}

export async function recoverExpiredRuns(options: RecoveryOptions, threadId?: string) {
  const locks = threadLocks(
    options.redis,
    options.prefix,
    new AbortController().signal,
    options.onError,
  );
  for (const { owner, run } of await candidates(options, threadId)) {
    try {
      await locks.withLock(run.threadId, () =>
        finishReservation({ ...options, owner }, run, "failed"),
      );
    } catch (err) {
      // Another producer or reaper still owns this lease. Readers can tail
      // its stream and the next sweep can recheck the durable state.
      if (!(err instanceof ThreadBusyError)) throw err;
    }
  }
}
