import { formatMcpToolName } from "@tenson/agent/mcp";
import { redactChatText } from "@tenson/agent/server";
import { schema, withDataScope, type DbSelectable } from "@tenson/db";
import { PERMISSIONS, type AuthzSnapshot } from "@tenson/shared";
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../../lib/errors";
import { builtinTools } from "../builtins";
import type { AgentServices } from "../chat";
import { redactArguments } from "../runs/service";
import type { ApprovalQuery, ApprovalItem } from "./schema";

const {
  agentThreads: threads,
  agentRuns: runs,
  agentInterrupts: interrupts,
  sysUsers: usersTable,
  agentMcpServers: sourcesTable,
} = schema;
// Scheduled turns allocate a fresh thread. Only its first Agent Run owns the unique Job Log link.
const origin = alias(runs, "scheduled_origin");
const approver = alias(usersTable, "approver");
const status = sql<ApprovalItem["status"]>`case
 when ${interrupts.decision}='expired' or (${interrupts.status}='pending' and ${interrupts.decidedAt} is null and ${interrupts.expiresAt}<=now()) then 'expired'
 when ${interrupts.status}='pending' and ${interrupts.decidedAt} is not null then 'resolved'
 else ${interrupts.status} end`;

// Apply eligibility before counting and paginating. Never contact a remote MCP server to render a list.
export async function approvalScope(
  db: DbSelectable,
  runtime: AgentServices,
  actor: AuthzSnapshot,
) {
  const tools = builtinTools(runtime, "copilot")
    .tools.filter(
      (entry) =>
        entry.riskLevel !== "read" &&
        [entry.permission, ...(entry.additionalPermissions ?? [])].every((code) =>
          actor.permissions.includes(code),
        ),
    )
    .map((entry) => entry.tool.name);
  const sources = await db
    .select({
      slug: sourcesTable.slug,
      agentIds: sourcesTable.agentIds,
      permissions: sourcesTable.requiredPermissions,
      policy: sourcesTable.toolPolicy,
    })
    .from(sourcesTable)
    .where(eq(sourcesTable.status, "active"));
  const remote = sources
    .filter((s) =>
      [PERMISSIONS.AGENT_CHAT, ...s.permissions].every((code) => actor.permissions.includes(code)),
    )
    .map((s) =>
      and(
        inArray(threads.agentId, s.agentIds),
        inArray(
          interrupts.toolName,
          s.policy
            .filter((p) => p.enabled && p.riskLevel === "write")
            .map((p) => formatMcpToolName(s.slug, p.name)),
        ),
      ),
    );
  return withDataScope(
    { deptId: threads.deptId, createdBy: threads.userId },
    actor,
    eq(interrupts.kind, "tool-approval"),
    isNotNull(interrupts.toolName),
    or(
      and(eq(threads.userId, actor.userId), eq(usersTable.serviceAccount, false)),
      and(
        isNotNull(origin.jobLogId),
        eq(usersTable.serviceAccount, true),
        or(inArray(interrupts.toolName, tools), ...remote),
      ),
    ),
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
      jobLogId: origin.jobLogId,
      userId: threads.userId,
      apiKeyId: threads.apiKeyId,
      approverName: approver.name,
      status: status.as("approval_status"),
    })
    .from(interrupts)
    .innerJoin(runs, and(eq(interrupts.runId, runs.runId), eq(runs.threadId, interrupts.threadId)))
    .innerJoin(threads, eq(threads.id, interrupts.threadId))
    .innerJoin(usersTable, eq(usersTable.id, threads.userId))
    .leftJoin(origin, and(eq(origin.threadId, threads.id), isNotNull(origin.jobLogId)))
    .leftJoin(approver, eq(approver.id, interrupts.approverId));
}
export type ApprovalRow = Awaited<ReturnType<typeof approvalRows>>[number];
function toItem({
  interrupt: row,
  status,
  agentId,
  jobLogId,
  approverName,
}: ApprovalRow): ApprovalItem {
  return {
    status,
    agentId,
    jobLogId,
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
  const where = and(
    await approvalScope(db, runtime, actor),
    query.status ? eq(status, query.status) : undefined,
  );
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
    and(eq(interrupts.interruptId, id), await approvalScope(runtime.db, runtime, actor)),
  );
  if (!row) throw DomainError.notFound("errors.notFound");
  return toItem(row);
}
