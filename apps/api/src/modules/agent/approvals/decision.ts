import { randomUUID } from "node:crypto";

import { redactChatText, ResumeError, validateWriteApproval } from "@tenson/agent/server";
import { schema, type DatabaseTransaction } from "@tenson/db";
import { PERMISSIONS, REALTIME_EVENT_TYPES } from "@tenson/shared";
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

const { agentInterrupts: interrupts } = schema;
export async function checkApprover(
  tx: DatabaseTransaction,
  runtime: AgentServices,
  userId: string,
  id: string,
) {
  // Personal automation owners may have no Department. The locked snapshot excludes service accounts.
  const actor = await runtime.authzService.getLockedSnapshot(tx, userId, {
    personalAutomation: true,
  });
  if (!actor?.permissions.includes(PERMISSIONS.AGENT_CHAT))
    throw DomainError.forbidden("errors.forbidden");
  const [row] = await approvalRows(tx).where(
    and(eq(interrupts.interruptId, id), approvalScope(actor)),
  );
  if (!row) throw DomainError.notFound("errors.notFound");
  if (
    row.rule
      ? !actor.permissions.includes(PERMISSIONS.AGENT_AUTOMATION_RUN)
      : actor.deptId === null || !actor.permissions.includes(PERMISSIONS.AGENT_RUN_LIST)
  )
    throw DomainError.forbidden("errors.forbidden");
  return { actor, row };
}

export async function executionPrincipal(
  runtime: AgentServices,
  row: ApprovalRow,
  sessionId?: string,
) {
  const { userId, apiKeyId } = row;
  const identity = {
    userId,
    apiKeyId: apiKeyId ?? undefined,
    automationId: row.automationId ?? undefined,
  };
  const owner = await runtime.db.transaction((tx) => agentPrincipal(tx, runtime, identity));
  if (
    !owner?.permissions.includes(PERMISSIONS.AGENT_CHAT) ||
    (row.automationId !== null && !owner.permissions.includes(PERMISSIONS.AGENT_AUTOMATION_RUN))
  )
    throw DomainError.forbidden("errors.forbidden");
  return { ...owner, ...identity, sessionId: apiKeyId ? undefined : sessionId };
}

export async function assertApprovalTool(
  runtime: AgentServices,
  row: ApprovalRow,
  allowedHosts: readonly string[] | undefined,
  sessionId?: string,
  editedArgs?: unknown,
) {
  const { agentId, interrupt } = row;
  const { toolName } = interrupt;
  if (
    row.rule &&
    (row.rule.agentSlug !== agentId ||
      row.rule.accessLevel === "read_only" ||
      toolName === "createMyAutomation" ||
      toolName === "updateMyAutomationStatus")
  )
    throw DomainError.forbidden("errors.forbidden");
  // Approval is personal. The original API Key can further restrict the owner's permissions.
  const principal = await executionPrincipal(runtime, row, sessionId);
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
    await validateWriteApproval(entry, principal, interrupt.originalArgs, editedArgs);
  } catch (error) {
    if (!(error instanceof ResumeError)) throw error;
    if (error.status === 400) throw DomainError.badRequest("validation.agentDecision");
    throw DomainError.forbidden("errors.forbidden");
  } finally {
    await remote?.close();
  }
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
  const { row } = await db.transaction((tx) => checkApprover(tx, runtime, userId, id));
  if (row.status === "expired") throw DomainError.conflict("errors.approvalExpired");
  if (row.status !== "pending") throw DomainError.conflict("errors.approvalHandled");
  const decision = body.decision === "approve" ? "approved" : "rejected";
  await assertApprovalTool(runtime, row, queue.allowedHosts, sessionId, body.editedArgs);
  const key = randomUUID();
  await db.transaction(async (tx) => {
    // Re-read the scope after remote discovery. The Worker locks the same row before reading the batch.
    await checkApprover(tx, runtime, userId, id);
    const now = new Date();
    const [claimed] = await tx
      .update(interrupts)
      .set({
        decision,
        decisionReason: body.reason,
        editedArgs: body.editedArgs,
        approverId: userId,
        decidedAt: now,
        idempotencyKey: queuedKey(key),
      })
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
    await queue.resume(id, key, sessionId);
  });
  await runtime.eventHub?.publishToUser(userId, {
    type: REALTIME_EVENT_TYPES.APPROVAL_CHANGED,
    payload: {},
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
