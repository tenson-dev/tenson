import { schema, type Database } from "@tenson/db";
import { and, eq, inArray, isNull, like, lte, or, sql } from "drizzle-orm";

const { agentInterrupts: interrupts, agentRuns: runs } = schema;
export async function expireApprovals(db: Database, signal: AbortSignal) {
  let count = 0;
  const limit = 500;
  while (true) {
    signal.throwIfAborted();
    const size = await db.transaction(async (tx) => {
      // Never cancel a claim that has crossed the runtime's dispatch boundary.
      const due = await tx
        .select({ id: interrupts.interruptId })
        .from(interrupts)
        .where(
          and(
            eq(interrupts.kind, "tool-approval"),
            eq(interrupts.status, "pending"),
            lte(interrupts.expiresAt, sql`now()`),
            or(isNull(interrupts.decidedAt), like(interrupts.idempotencyKey, "queued %")),
          ),
        )
        .orderBy(interrupts.expiresAt, interrupts.interruptId)
        .limit(limit)
        .for("update", { skipLocked: true });
      if (!due.length) return 0;
      const now = Date.now();
      const expired = await tx
        .update(interrupts)
        .set({ status: "cancelled", decision: "expired", resolvedAt: now })
        .where(
          inArray(
            interrupts.interruptId,
            due.map((x) => x.id),
          ),
        )
        .returning({
          interruptId: interrupts.interruptId,
          runId: interrupts.runId,
          threadId: interrupts.threadId,
        });
      await tx
        .update(runs)
        .set({ status: "aborted", finishedAt: now })
        .where(
          and(
            eq(runs.status, "interrupted"),
            inArray(
              runs.runId,
              expired.map((x) => x.runId),
            ),
          ),
        );
      await tx.insert(schema.sysAuditLogs).values(
        expired.map(({ interruptId, runId, threadId }) => ({
          actorType: "agent" as const,
          action: "agent:approval:expire",
          method: "POST",
          path: "/api/agents/approvals",
          interruptId,
          statusCode: 200,
          durationMs: 0,
          payload: {
            before: { status: "pending" },
            after: { status: "cancelled" },
            meta: { reason: "expired", runId, threadId },
          },
        })),
      );
      return expired.length;
    });
    count += size;
    if (size < limit) return count;
  }
}
