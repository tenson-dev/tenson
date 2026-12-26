import { redactChatText } from "@tenson/agent/server";
import { type Database, matchesKeyword, schema, withDataScope } from "@tenson/db";
import {
  redactSensitiveData,
  sandboxExecution,
  delegationTrace,
  type AuthzSnapshot,
} from "@tenson/shared";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../../lib/errors";
import { pendingInterrupt } from "../approvals/batch";
import { readRunEvidence } from "./evidence";
import {
  agentRunStatusSchema,
  authorizationSummarySchema,
  runModelSchema,
  type AgentInterruptItemDto,
  type AgentRunDetailDto,
  type AgentRunItemDto,
  type AgentRunStatus,
  type ListAgentRunsQuery,
  type ListAgentRunsResponseDto,
} from "./schema";

// Privacy invariant: this module intentionally never imports, joins, or reads `agentMessages`.
const {
  agentInterrupts: interrupts,
  agentRuns: runs,
  sysDepartments: departments,
  sysUsers: users,
} = schema;

const parent = alias(runs, "agent_run_parent");
const ownerUser = alias(users, "agent_run_owner_user");
const approverUser = alias(users, "agent_interrupt_approver_user");

export function redactArguments(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(redactSensitiveData(value ?? null), (_, part: unknown) =>
      typeof part === "string" ? redactChatText(part) : part,
    ),
  );
}

function zonedOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochMs));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour") % 24,
    part("minute"),
    part("second"),
  );
  return asUtc - epochMs;
}

function localMidnightEpochMs(dateValue: string, dayOffset: number, timeZone: string): number {
  const [year, month, day] = dateValue.split("-").map(Number) as [number, number, number];
  const targetUtc = Date.UTC(year, month - 1, day + dayOffset, 0, 0, 0, 0);
  const firstGuess = targetUtc - zonedOffsetMs(targetUtc, timeZone);
  return targetUtc - zonedOffsetMs(firstGuess, timeZone);
}

export function buildEpochMsDateRange(
  input: Pick<ListAgentRunsQuery, "startAt" | "endAt" | "endBefore">,
  timeZone: string,
) {
  const startMs = input.startAt
    ? input.startAt.length === 10
      ? localMidnightEpochMs(input.startAt, 0, timeZone)
      : Date.parse(input.startAt)
    : undefined;
  const endDateExclusiveMs =
    input.endAt && input.endAt.length === 10
      ? localMidnightEpochMs(input.endAt, 1, timeZone)
      : undefined;
  const endInstantMs = input.endAt && input.endAt.length > 10 ? Date.parse(input.endAt) : undefined;
  const endBeforeMs = input.endBefore ? Date.parse(input.endBefore) : undefined;

  return and(
    startMs !== undefined ? gte(runs.startedAt, startMs) : undefined,
    endDateExclusiveMs !== undefined ? lt(runs.startedAt, endDateExclusiveMs) : undefined,
    endInstantMs !== undefined ? lte(runs.startedAt, endInstantMs) : undefined,
    endBeforeMs !== undefined ? lt(runs.startedAt, endBeforeMs) : undefined,
  );
}

export function buildPhoenixTraceUrl(
  phoenixUrl: string | undefined,
  traceId: string | null,
): string | null {
  if (!phoenixUrl || !traceId) return null;
  const normalized = phoenixUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1\/traces$/, "");
  const parsed = URL.parse(normalized);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }
  return `${normalized}/traces/${encodeURIComponent(traceId)}`;
}

function normalizeRunStatus(status: string): AgentRunStatus {
  const parsed = agentRunStatusSchema.safeParse(status);
  return parsed.success ? parsed.data : "failed";
}

function toIsoDateTime(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

export function createAgentRunsService(
  db: Database,
  options: { readonly phoenixUrl?: string | (() => string | undefined) } = {},
) {
  const interruptSummary = db
    .select({
      runId: interrupts.runId,
      interruptCount: sql<number>`count(*)::int`.as("interrupt_count"),
      pendingInterruptCount: sql<number>`count(*) filter (where ${pendingInterrupt})::int`.as(
        "pending_interrupt_count",
      ),
      approvedInterruptCount:
        sql<number>`count(*) filter (where ${interrupts.decision} = 'approved')::int`.as(
          "approved_interrupt_count",
        ),
      rejectedInterruptCount:
        sql<number>`count(*) filter (where ${interrupts.decision} = 'rejected')::int`.as(
          "rejected_interrupt_count",
        ),
      cancelledInterruptCount:
        sql<number>`count(*) filter (where ${interrupts.status} = 'cancelled' or ${interrupts.decision} = 'cancelled')::int`.as(
          "cancelled_interrupt_count",
        ),
    })
    .from(interrupts)
    .groupBy(interrupts.runId)
    .as("agent_run_interrupt_summary");

  const runSelection = {
    automationId: runs.automationId,
    automationName: sql<string | null>`${runs.details}->'automation'->>'automationName'`,
    triggerType: sql<AgentRunItemDto["triggerType"]>`${runs.details}->'automation'->>'triggerType'`,
    skipDelivery: sql<boolean>`coalesce((${runs.details}->'automation'->>'skipDelivery')::boolean, false)`,
    deliveryResults: sql<
      AgentRunItemDto["deliveryResults"]
    >`coalesce(${runs.details}->'deliveryResults', '[]'::jsonb)`,
    runId: runs.runId,
    parentRunId: parent.runId,
    definitionVersionNumber: runs.definitionVersionNumber,
    threadDeleted: sql<boolean>`${runs.threadId} is null`,
    threadId: runs.originThreadId,
    threadTitle: runs.threadTitleSnapshot,
    agentId: runs.agentSlug,
    status: runs.status,
    userId: runs.userId,
    userName: ownerUser.name,
    username: ownerUser.username,
    userArchived: sql<boolean>`${ownerUser.deletedAt} IS NOT NULL`,
    deptId: runs.deptId,
    deptName: departments.name,
    startedAt: runs.startedAt,
    finishedAt: runs.finishedAt,
    traceId: runs.traceId,
    interruptCount: sql<number>`COALESCE(${interruptSummary.interruptCount}, 0)::int`,
    pendingInterruptCount: sql<number>`COALESCE(${interruptSummary.pendingInterruptCount}, 0)::int`,
    approvedInterruptCount: sql<number>`COALESCE(${interruptSummary.approvedInterruptCount}, 0)::int`,
    rejectedInterruptCount: sql<number>`COALESCE(${interruptSummary.rejectedInterruptCount}, 0)::int`,
    cancelledInterruptCount: sql<number>`COALESCE(${interruptSummary.cancelledInterruptCount}, 0)::int`,
  };

  function selectRuns(actor: AuthzSnapshot, detail = false) {
    return (
      db
        .select({
          ...runSelection,
          ...(detail && {
            definitionId: runs.definitionId,
            definitionVersionId: runs.definitionVersionId,
            authzSnapshot: runs.authzSnapshot,
            sandboxExecutions: runs.sandboxExecutions,
            delegations: sql<unknown>`${runs.details}->'delegations'`,
            model: sql<unknown>`jsonb_strip_nulls(jsonb_build_object(
        'modelId',${runs.details}->'modelId', 'modelName',${runs.details}->'modelName',
        'connectionId',${runs.details}->'connectionId','api',${runs.details}->'api',
        'fallbacks',${runs.details}->'fallbacks'))`,
          }),
        })
        .from(runs)
        // A visible resume must not disclose the identifier of an out-of-scope parent.
        .leftJoin(
          parent,
          withDataScope(
            { deptId: parent.deptId, createdBy: parent.userId },
            actor,
            eq(parent.runId, runs.parentRunId),
          ),
        )
        .leftJoin(ownerUser, eq(runs.userId, ownerUser.id))
        .leftJoin(departments, eq(runs.deptId, departments.id))
        .leftJoin(interruptSummary, eq(runs.runId, interruptSummary.runId))
    );
  }

  function toRunItemDto(row: Awaited<ReturnType<typeof selectRuns>>[number]): AgentRunItemDto {
    const durationMs = row.finishedAt !== null ? Math.max(0, row.finishedAt - row.startedAt) : null;
    return {
      runId: row.runId,
      parentRunId: row.parentRunId,
      threadDeleted: row.threadDeleted,
      definitionVersionNumber: row.definitionVersionNumber,
      automationId: row.automationId,
      automationName: row.automationName,
      triggerType: row.triggerType,
      skipDelivery: row.skipDelivery,
      deliveryResults: row.deliveryResults,
      // Migration 0004 backfilled these four fields before allowing the thread link to detach.
      threadId: row.threadId!,
      threadTitle: row.threadTitle!,
      agentId: row.agentId!,
      status: normalizeRunStatus(row.status),
      userId: row.userId!,
      userName: row.userName,
      username: row.username,
      userArchived: Boolean(row.userArchived),
      deptId: row.deptId,
      deptName: row.deptName,
      startedAt: toIsoDateTime(row.startedAt),
      finishedAt: row.finishedAt !== null ? toIsoDateTime(row.finishedAt) : null,
      durationMs,
      traceId: row.traceId,
      interruptCount: row.interruptCount,
      pendingInterruptCount: row.pendingInterruptCount,
      approvedInterruptCount: row.approvedInterruptCount,
      rejectedInterruptCount: row.rejectedInterruptCount,
      cancelledInterruptCount: row.cancelledInterruptCount,
    };
  }

  function buildListWhere(input: ListAgentRunsQuery, actor: AuthzSnapshot, timeZone: string) {
    const hasInterruptsFilter =
      input.hasInterrupts === "true"
        ? isNotNull(interruptSummary.runId)
        : input.hasInterrupts === "false"
          ? isNull(interruptSummary.runId)
          : undefined;

    return withDataScope(
      { deptId: runs.deptId, createdBy: runs.userId },
      actor,
      matchesKeyword(
        input.keyword,
        runs.threadTitleSnapshot,
        runs.originThreadId,
        runs.agentSlug,
        ownerUser.name,
        ownerUser.username,
        departments.name,
        runs.runId,
        runs.traceId,
      ),
      input.status ? eq(runs.status, input.status) : undefined,
      input.automationId ? eq(runs.automationId, input.automationId) : undefined,
      hasInterruptsFilter,
      buildEpochMsDateRange(input, timeZone),
    );
  }

  async function readInterrupts(runIds: string[]) {
    const interruptRows = await db
      .select({
        interruptId: interrupts.interruptId,
        runId: interrupts.runId,
        kind: interrupts.kind,
        toolCallId: interrupts.toolCallId,
        toolName: interrupts.toolName,
        status: interrupts.status,
        originalArgs: interrupts.originalArgs,
        editedArgs: interrupts.editedArgs,
        decision: interrupts.decision,
        decisionReason: interrupts.decisionReason,
        approverId: interrupts.approverId,
        approverName: approverUser.name,
        approverUsername: approverUser.username,
        approverArchived: sql<boolean>`${approverUser.deletedAt} IS NOT NULL`,
        requestedAt: interrupts.requestedAt,
        resolvedAt: interrupts.resolvedAt,
        expiresAt: interrupts.expiresAt,
        notifiedAt: interrupts.notifiedAt,
        decidedAt: interrupts.decidedAt,
      })
      .from(interrupts)
      .leftJoin(approverUser, eq(interrupts.approverId, approverUser.id))
      .where(inArray(interrupts.runId, runIds))
      .orderBy(asc(interrupts.requestedAt), asc(interrupts.interruptId));

    const formattedInterrupts: AgentInterruptItemDto[] = interruptRows.map((item) => ({
      interruptId: item.interruptId,
      runId: item.runId,
      kind: item.kind,
      toolCallId: item.toolCallId,
      toolName: item.toolName,
      status: item.status,
      originalArgs: redactArguments(item.originalArgs),
      editedArgs: redactArguments(item.editedArgs),
      decision: item.decision,
      decisionReason: item.decisionReason && redactChatText(item.decisionReason),
      approverId: item.approverId,
      approverName: item.approverName,
      approverUsername: item.approverUsername,
      approverArchived: Boolean(item.approverArchived),
      requestedAt: toIsoDateTime(item.requestedAt),
      resolvedAt: item.resolvedAt !== null ? toIsoDateTime(item.resolvedAt) : null,
      expiresAt: item.expiresAt?.toISOString() ?? null,
      notifiedAt: item.notifiedAt?.toISOString() ?? null,
      decidedAt: item.decidedAt !== null ? item.decidedAt.toISOString() : null,
    }));

    return Map.groupBy(formattedInterrupts, (item) => item.runId);
  }

  async function readTurn(
    runId: string,
    actor: AuthzSnapshot,
    includeChain: boolean,
    automationId?: number,
  ): Promise<AgentRunDetailDto[]> {
    const scope = { deptId: runs.deptId, createdBy: runs.userId };
    // Retry/edit also sets parentRunId. Follow only interrupt → resume edges,
    // using the immutable thread identity even after deletion. UNION visits each
    // node once. A Department change may hide an intermediate run, so scope
    // the starting point and every returned row independently.
    const primary = db
      .select({ runId: runs.runId })
      .from(runs)
      .where(
        withDataScope(
          scope,
          actor,
          eq(runs.runId, runId),
          automationId ? eq(runs.automationId, automationId) : undefined,
        ),
      );
    const linked = sql`(with recursive turn as (
      select run_id, parent_run_id, origin_thread_id, status, details->>'retryAction' as retry
      from ${runs} where run_id in ${primary}
      union
      select r.run_id, r.parent_run_id, r.origin_thread_id, r.status, r.details->>'retryAction'
      from ${runs} r join turn t on r.origin_thread_id=t.origin_thread_id and (
        (r.run_id=t.parent_run_id and r.status='interrupted' and t.retry is null)
        or (r.parent_run_id=t.run_id and t.status='interrupted' and r.details->>'retryAction' is null)
      )
    ) select run_id from turn)`;
    const members = await db
      .select({
        runId: runs.runId,
        parentRunId: runs.parentRunId,
        status: runs.status,
        startedAt: runs.startedAt,
        finishedAt: runs.finishedAt,
        definitionVersionNumber: runs.definitionVersionNumber,
      })
      .from(runs)
      .where(withDataScope(scope, actor, inArray(runs.runId, linked)))
      .orderBy(runs.startedAt, runs.runId);
    if (!members.length) throw DomainError.notFound("errors.agentRunNotFound");
    const ids = new Set(members.map((row) => row.runId));
    const visibleParent = (id: string | null) => (id && ids.has(id) ? id : null);
    const chain = members.map((row) => ({
      ...row,
      parentRunId: visibleParent(row.parentRunId),
      isCurrent: row.runId === runId,
      status: normalizeRunStatus(row.status),
      startedAt: toIsoDateTime(row.startedAt),
      finishedAt: row.finishedAt === null ? null : toIsoDateTime(row.finishedAt),
    }));
    const runIds = includeChain ? [...ids] : [runId];
    const [rows, byRun, evidence] = await Promise.all([
      selectRuns(actor, true)
        .where(inArray(runs.runId, runIds))
        .orderBy(runs.startedAt, runs.runId),
      readInterrupts(runIds),
      readRunEvidence(db, runIds, actor),
    ]);
    if (!rows.some((row) => row.runId === runId))
      throw DomainError.notFound("errors.agentRunNotFound");
    return rows.map((row) => {
      const delegations = delegationTrace.array().safeParse(row.delegations);
      const model = runModelSchema.safeParse(row.model);
      return {
        ...toRunItemDto(row),
        definitionId: row.definitionId ?? null,
        definitionVersionId: row.definitionVersionId ?? null,
        chain,
        authzSnapshot: authorizationSummarySchema.nullable().parse(row.authzSnapshot),
        ...evidence(row.runId),
        sandboxExecutions: sandboxExecution.array().parse(row.sandboxExecutions),
        ...(delegations.success && { delegations: delegations.data }),
        ...(model.success && { model: model.data }),
        traceUrl: buildPhoenixTraceUrl(
          typeof options.phoenixUrl === "function" ? options.phoenixUrl() : options.phoenixUrl,
          row.traceId,
        ),
        interrupts: byRun.get(row.runId) ?? [],
      };
    });
  }

  return {
    async listRuns(
      input: ListAgentRunsQuery,
      actor: AuthzSnapshot,
      timeZone: string,
    ): Promise<ListAgentRunsResponseDto> {
      const whereClause = buildListWhere(input, actor, timeZone);
      const order = input.sortOrder === "asc" ? asc : desc;
      const sortColumn =
        input.sortBy === "finishedAt"
          ? runs.finishedAt
          : input.sortBy === "status"
            ? runs.status
            : runs.startedAt;

      const matchingRuns = db
        .select({ runId: runs.runId })
        .from(runs)
        .leftJoin(ownerUser, eq(runs.userId, ownerUser.id))
        .leftJoin(departments, eq(runs.deptId, departments.id))
        .leftJoin(interruptSummary, eq(runs.runId, interruptSummary.runId))
        .where(whereClause)
        .as("matching_agent_runs");

      const [total, rows] = await Promise.all([
        db.$count(matchingRuns),
        selectRuns(actor)
          .where(whereClause)
          .orderBy(order(sortColumn), desc(runs.startedAt), desc(runs.runId))
          .limit(input.pageSize)
          .offset((input.page - 1) * input.pageSize),
      ]);

      return {
        items: rows.map(toRunItemDto),
        total,
        page: input.page,
        pageSize: input.pageSize,
      };
    },

    async getRunById(runId: string, actor: AuthzSnapshot, automationId?: number) {
      const [detail] = await readTurn(runId, actor, false, automationId);
      return detail!;
    },
    exportRuns(runId: string, actor: AuthzSnapshot) {
      return readTurn(runId, actor, true);
    },
  };
}
