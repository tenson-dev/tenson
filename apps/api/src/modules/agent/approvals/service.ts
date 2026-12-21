import { redactChatText } from "@tenson/agent/server";
import { schema, withDataScope, type DbSelectable } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, or, isNull, isNotNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../../lib/errors";
import type { AgentServices } from "../chat";
import { redactArguments } from "../runs/service";
import type { ApprovalQuery, ApprovalItem } from "./schema";

const {
  agentAutomations: rules,
  agentThreads: threads,
  agentRuns: runs,
  agentInterrupts: interrupts,
  sysUsers: usersTable,
} = schema;
const approver = alias(usersTable, "approver");
const status = sql<ApprovalItem["status"]>`case
 when ${interrupts.decision}='expired' or (${interrupts.status}='pending' and ${interrupts.decidedAt} is null and ${interrupts.expiresAt}<=now()) then 'expired'
 when ${interrupts.status}='pending' and ${interrupts.decidedAt} is not null then 'resolved'
 else ${interrupts.status} end`;

export function approvalScope(actor: AuthzSnapshot) {
  return withDataScope(
    { deptId: threads.deptId, createdBy: threads.userId },
    actor,
    eq(interrupts.kind, "tool-approval"),
    isNotNull(interrupts.toolName),
    or(
      and(isNull(runs.automationId), sql`not (${runs.details} ? 'automation')`),
      eq(rules.userId, actor.userId),
    ),
    eq(threads.userId, actor.userId),
    eq(usersTable.serviceAccount, false),
  );
}

export function approvalRows(db: DbSelectable) {
  return db
    .select({
      interrupt: {
        interruptId: interrupts.interruptId,
        runId: interrupts.runId,
        threadId: interrupts.threadId,
        toolName: interrupts.toolName,
        originalArgs: interrupts.originalArgs,
        editedArgs: interrupts.editedArgs,
        status: interrupts.status,
        decision: interrupts.decision,
        decisionReason: interrupts.decisionReason,
        requestedAt: interrupts.requestedAt,
        decidedAt: interrupts.decidedAt,
        expiresAt: interrupts.expiresAt,
        notifiedAt: interrupts.notifiedAt,
        idempotencyKey: interrupts.idempotencyKey,
      },
      agentId: threads.agentId,
      automationId: runs.automationId,
      automation: sql<unknown>`${runs.details}->'automation'`,
      rule: rules,
      userId: threads.userId,
      apiKeyId: threads.apiKeyId,
      approverName: approver.name,
      status: status.as("approval_status"),
    })
    .from(interrupts)
    .innerJoin(runs, and(eq(interrupts.runId, runs.runId), eq(runs.threadId, interrupts.threadId)))
    .innerJoin(threads, eq(threads.id, interrupts.threadId))
    .innerJoin(usersTable, eq(usersTable.id, threads.userId))
    .leftJoin(rules, eq(rules.id, runs.automationId))
    .leftJoin(approver, eq(approver.id, interrupts.approverId));
}
export type ApprovalRow = Awaited<ReturnType<typeof approvalRows>>[number];
function toItem({
  interrupt: row,
  status,
  agentId,
  automationId,
  approverName,
}: ApprovalRow): ApprovalItem {
  return {
    status,
    agentId,
    automationId,
    approverName,
    interruptId: row.interruptId,
    threadId: row.threadId,
    runId: row.runId,
    toolName: redactChatText(row.toolName!),
    originalArgs: redactArguments(row.originalArgs),
    editedArgs: redactArguments(row.editedArgs),
    decision: row.decision,
    decisionReason: row.decisionReason && redactChatText(row.decisionReason),
    requestedAt: new Date(row.requestedAt).toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    notifiedAt: row.notifiedAt?.toISOString() ?? null,
  };
}

export async function listApprovals(
  runtime: AgentServices,
  actor: AuthzSnapshot,
  query: ApprovalQuery,
) {
  const { db } = runtime;
  const where = and(approvalScope(actor), query.status ? eq(status, query.status) : undefined);
  const { page, pageSize } = query;
  const [rows, total] = await Promise.all([
    approvalRows(db)
      .where(where)
      .orderBy(desc(interrupts.requestedAt), desc(interrupts.interruptId))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.$count(approvalRows(db).where(where).as("matching_approvals")),
  ]);
  return { items: rows.map(toItem), total, page, pageSize };
}
export async function getApproval(runtime: AgentServices, actor: AuthzSnapshot, id: string) {
  const [row] = await approvalRows(runtime.db).where(
    and(eq(interrupts.interruptId, id), approvalScope(actor)),
  );
  if (!row) throw DomainError.notFound("errors.notFound");
  return toItem(row);
}
