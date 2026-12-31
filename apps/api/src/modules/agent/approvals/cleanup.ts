import { schema, type Database } from "@tenson/db";
import { and, eq, inArray } from "drizzle-orm";

import type { createNotificationHub } from "../../notifications";
import { approvalCancellationKey, expirableApproval } from "./batch";
const { agentInterrupts: interrupts, agentRuns: runs } = schema;
export async function expireApprovals(
  db: Database,
  signal: AbortSignal,
  notifications: Pick<ReturnType<typeof createNotificationHub>, "cancelPending">,
) {
  let count = 0;
  const limit = 500;
  while (true) {
    signal.throwIfAborted();
    const ids = await db.transaction(async (tx) => {
      const due = await tx
        .select({ id: interrupts.interruptId })
        .from(interrupts)
        .where(expirableApproval)
        .orderBy(interrupts.expiresAt, interrupts.interruptId)
        .limit(limit)
        .for("update", { skipLocked: true });
      if (!due.length) return [];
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
      return expired.map(({ interruptId }) => interruptId);
    });
    if (ids.length) await notifications.cancelPending(...ids.map(approvalCancellationKey));
    count += ids.length;
    if (ids.length < limit) return count;
  }
}
