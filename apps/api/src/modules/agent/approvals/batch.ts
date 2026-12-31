import { type Database, schema } from "@tenson/db";
import { and, eq, gt, inArray, isNull, like, lte, or, sql } from "drizzle-orm";

import type { ApprovalItem } from "./schema";

const interrupts = schema.agentInterrupts;
// A space cannot occur in an interactive Idempotency-Key.
const queuedPrefix = "queued ";
export const queuedKey = (key: string) => queuedPrefix + key;

const cancellationPrefix = "approval:";
export const approvalCancellationKey = (id: string) => cancellationPrefix + id;
export const approvalInterruptId = (key: string) => key.slice(cancellationPrefix.length);

// A decision leaves the inbox immediately. The runtime still counts every
// pending interrupt until it can consume the whole generation.
export const pendingInterrupt = eq(interrupts.status, "pending");
export const activeInterrupt = and(pendingInterrupt, gt(interrupts.expiresAt, sql`now()`));
const pendingApproval = and(eq(interrupts.kind, "tool-approval"), pendingInterrupt);
export const awaitingDecision = and(
  pendingApproval,
  isNull(interrupts.decidedAt),
  gt(interrupts.expiresAt, sql`clock_timestamp()`),
);
// Cleanup may cancel a queued decision but must never reclaim a runtime claim.
export const expirableApproval = and(
  pendingApproval,
  lte(interrupts.expiresAt, sql`now()`),
  or(isNull(interrupts.decidedAt), like(interrupts.idempotencyKey, queuedPrefix + "%")),
);
export const inboxStatus = sql<ApprovalItem["status"]>`case
 when ${interrupts.decision}='expired' or (${pendingInterrupt} and ${interrupts.decidedAt} is null and ${interrupts.expiresAt}<=now()) then 'expired'
 when ${pendingInterrupt} and ${interrupts.decidedAt} is not null then 'resolved'
 else ${interrupts.status} end`;

export async function queuedBatch(
  db: Database,
  interrupt: Pick<
    typeof interrupts.$inferSelect,
    "status" | "idempotencyKey" | "runId" | "threadId"
  >,
  key: string,
) {
  if (
    interrupt.threadId === null ||
    interrupt.status !== "pending" ||
    interrupt.idempotencyKey !== queuedKey(key)
  )
    return;
  // The SDK consumes a generation as one batch. Earlier decisions remain reserved until the last sibling arrives.
  const siblings = await db
    .select({
      interruptId: interrupts.interruptId,
      approverId: interrupts.approverId,
      idempotencyKey: interrupts.idempotencyKey,
      decision: interrupts.decision,
      decisionReason: interrupts.decisionReason,
      editedArgs: interrupts.editedArgs,
    })
    .from(interrupts)
    .where(
      and(
        eq(interrupts.runId, interrupt.runId),
        eq(interrupts.threadId, interrupt.threadId),
        pendingApproval,
      ),
    );
  if (!siblings.length || siblings.some((s) => !s.idempotencyKey?.startsWith(queuedPrefix))) return;
  return {
    siblings,
    release: async () => {
      // A dispatch exchanges these tokens atomically in reserveRun. Never reopen a dispatched write.
      const released = await db
        .update(interrupts)
        .set({
          decision: null,
          decisionReason: null,
          approverId: null,
          decidedAt: null,
          editedArgs: null,
          idempotencyKey: null,
        })
        .where(
          and(
            pendingInterrupt,
            inArray(
              interrupts.idempotencyKey,
              siblings.map((s) => s.idempotencyKey!),
            ),
          ),
        )
        .returning({ id: interrupts.interruptId });
      return released.length > 0;
    },
  };
}
