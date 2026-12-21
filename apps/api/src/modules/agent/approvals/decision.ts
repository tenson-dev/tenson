import { randomUUID } from "node:crypto";

import {
  redactChatText,
  ResumeError,
  validateWriteApproval,
  type AgentToolEntry,
} from "@tenson/agent/server";
import { schema, type DatabaseTransaction } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import { and, eq, gt, isNull, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import type { ApiRuntime } from "../../../lib/runtime";
import { recordAuditDiff } from "../../../middlewares/audit";
import { builtinTools } from "../builtins";
import type { AgentServices } from "../chat";
import { resolveAgent } from "../definitions/access";
import { createMcpServerService } from "../mcp/service";
import { agentPrincipal } from "../principal";
import type { Decision } from "./schema";
import { approvalRows, approvalScope, type ApprovalRow } from "./service";

const { agentInterrupts: interrupts, sysUsers: usersTable } = schema;
export async function checkApprover(
  tx: DatabaseTransaction,
  runtime: AgentServices,
  userId: string,
  id: string,
) {
  const actor = await agentPrincipal(tx, runtime, { userId });
  if (!actor?.permissions.includes(PERMISSIONS.AGENT_RUN_LIST))
    throw DomainError.forbidden("errors.forbidden");
  const [human] = await tx
    .select({ service: usersTable.serviceAccount })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  if (human?.service !== false) throw DomainError.forbidden("errors.forbidden");
  const [row] = await approvalRows(tx).where(
    and(eq(interrupts.interruptId, id), await approvalScope(tx, runtime, actor)),
  );
  if (!row) throw DomainError.notFound("errors.notFound");
  return { actor, row };
}

export async function executionPrincipal(
  runtime: AgentServices,
  row: ApprovalRow,
  sessionId?: string,
) {
  const { userId, jobLogId, apiKeyId } = row;
  const identity = { userId, jobLogId: jobLogId ?? undefined, apiKeyId: apiKeyId ?? undefined };
  const owner = await runtime.db.transaction((tx) => agentPrincipal(tx, runtime, identity));
  if (!owner?.permissions.includes(PERMISSIONS.AGENT_CHAT))
    throw DomainError.forbidden("errors.forbidden");
  return { ...owner, ...identity, sessionId: jobLogId || apiKeyId ? undefined : sessionId };
}

async function withToolEntry<T>(
  runtime: AgentServices,
  agentId: string,
  principal: NonNullable<Awaited<ReturnType<typeof agentPrincipal>>>,
  toolName: string | null,
  allowedHosts: readonly string[] | undefined,
  run: (entry: AgentToolEntry) => Promise<T>,
) {
  const definition = await resolveAgent(runtime.db, principal, agentId);
  const remote = toolName?.startsWith("mcp__")
    ? await createMcpServerService({
        db: runtime.db,
        fieldCryptoKeyRing: runtime.fieldCryptoKeyRing,
        allowedHosts,
      }).loadRuntimeToolsForActor(agentId, principal)
    : undefined;
  try {
    const entry = (
      remote?.tools ??
      builtinTools(runtime, agentId).tools.filter((x) => definition.tools.includes(x.tool.name))
    ).find((x) => x.tool.name === toolName);
    if (!entry) throw DomainError.forbidden("errors.forbidden");
    return await run(entry);
  } catch (error) {
    if (!(error instanceof ResumeError)) throw error;
    if (error.status === 400) throw DomainError.badRequest("validation.agentDecision");
    throw DomainError.forbidden("errors.forbidden");
  } finally {
    await remote?.close();
  }
}

export async function withApprovalTool<T>(
  runtime: AgentServices,
  row: ApprovalRow,
  allowedHosts: readonly string[] | undefined,
  check: (entry: AgentToolEntry) => Promise<T>,
  sessionId?: string,
  editedArgs?: unknown,
) {
  const owner = await executionPrincipal(runtime, row, sessionId);
  return withToolEntry(
    runtime,
    row.agentId,
    owner,
    row.interrupt.toolName,
    allowedHosts,
    async (entry) => {
      await validateWriteApproval(entry, owner, row.interrupt.originalArgs, editedArgs);
      return await check(entry);
    },
  );
}

export async function decideApproval(
  runtime: ApiRuntime,
  userId: string,
  sessionId: string,
  id: string,
  body: Decision,
) {
  const queue = runtime.approvals;
  if (!queue) throw DomainError.forbidden("errors.forbidden");
  const { db } = runtime;
  const { row, actor } = await db.transaction((tx) => checkApprover(tx, runtime, userId, id));
  if (row.status === "expired") throw DomainError.conflict("errors.approvalExpired");
  if (row.status !== "pending") throw DomainError.conflict("errors.approvalHandled");
  const decision = body.decision === "approve" ? "approved" : "rejected";
  let directReject = false;
  try {
    await withApprovalTool(
      runtime,
      row,
      queue.allowedHosts,
      (entry) =>
        validateWriteApproval(
          entry,
          { ...actor, sessionId },
          row.interrupt.originalArgs,
          body.editedArgs,
        ),
      sessionId,
      body.editedArgs,
    );
  } catch (error) {
    // Allow an authorized human approver to reject and cancel a Service Account's pending item
    // even if the originating Service Account lost permissions, while still enforcing the approver's own live permission.
    if (
      body.decision === "reject" &&
      row.userId !== userId &&
      error instanceof DomainError &&
      error.status === 403
    ) {
      await withToolEntry(
        runtime,
        row.agentId,
        actor,
        row.interrupt.toolName,
        queue.allowedHosts,
        (entry) =>
          validateWriteApproval(entry, { ...actor, sessionId }, row.interrupt.originalArgs),
      );
      directReject = true;
    } else {
      throw error;
    }
  }
  const key = randomUUID();
  await db.transaction(async (tx) => {
    // Re-read the scope after remote discovery. The Worker locks the same row before reading the batch.
    await checkApprover(tx, runtime, userId, id);
    const now = new Date();
    const [claimed] = await tx
      .update(interrupts)
      .set(
        directReject
          ? {
              status: "cancelled",
              decision,
              decisionReason: body.reason,
              approverId: userId,
              decidedAt: now,
              resolvedAt: now.getTime(),
            }
          : {
              decision,
              decisionReason: body.reason,
              editedArgs: body.editedArgs,
              approverId: userId,
              decidedAt: now,
              idempotencyKey: queuedKey(key),
            },
      )
      .where(
        and(
          eq(interrupts.interruptId, id),
          eq(interrupts.status, "pending"),
          isNull(interrupts.decidedAt),
          gt(interrupts.expiresAt, sql`clock_timestamp()`),
        ),
      )
      .returning({ id: interrupts.interruptId });
    if (!claimed) throw DomainError.conflict("errors.approvalHandled");
    if (directReject) {
      await tx
        .update(schema.agentRuns)
        .set({ status: "aborted", finishedAt: now.getTime() })
        .where(
          and(
            eq(schema.agentRuns.runId, row.interrupt.runId),
            eq(schema.agentRuns.status, "interrupted"),
          ),
        );
    } else {
      await queue.resume(id, key, sessionId);
    }
  });
  recordAuditDiff({
    meta: {
      interruptId: id,
      runId: row.interrupt.runId,
      decision,
      edited: body.editedArgs !== undefined,
      reason: body.reason && redactChatText(body.reason),
    },
  });
}

// A space is outside the interactive Idempotency-Key alphabet.
export const queuedKey = (key: string) => "queued " + key;
