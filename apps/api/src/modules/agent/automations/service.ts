import { schema, matchesKeyword, type DatabaseTransaction } from "@tenson/db";
import { ERROR_CODES, type AuthzSnapshot, type AgentAutomationInput } from "@tenson/shared";
import { defaultTimezoneSetting } from "@tenson/shared/settings";
import { and, eq, desc, sql } from "drizzle-orm";

import { DomainError, extractPgErrorCode } from "../../../lib/errors";
import { computeNextRunAt, normalizeCronExpression } from "../../../lib/infra/cron";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../../middlewares/audit";
import { loadAgentAutomationPolicy } from "../policy/settings";
import { agentRunStatusSchema } from "../runs/schema";
import { authorizeAutomation, agentAutomationOptions, requireAutomationModel } from "./access";
import { briefing, type AutomationQuery, type AutomationPatch, type HistoryQuery } from "./schema";

const {
  agentAutomations: rules,
  agentRuns: runs,
  agentDefinitions: agents,
  agentThreads: threads,
} = schema;

export function normalizeAutomationCron(expression: string) {
  const cron = normalizeCronExpression(expression);
  if (cron.split(" ").length !== 5) throw DomainError.badRequest("errors.cronFields");
  return cron;
}

const owned = (actor: AuthzSnapshot, id: number) =>
  and(eq(rules.userId, actor.userId), eq(rules.id, id));
type Rule = typeof rules.$inferSelect;
function audit({
  id,
  name,
  agentSlug,
  status,
  accessLevel,
  triggerType,
  runAt,
  carryLastResult,
  approvalTimeoutMinutes,
  cronExpression,
  timezone,
  timeoutMs,
  delivery,
}: Rule) {
  return {
    id,
    name,
    agentSlug,
    status,
    accessLevel,
    triggerType,
    runAt,
    carryLastResult,
    approvalTimeoutMinutes,
    cronExpression,
    timezone,
    timeoutMs,
    channels: Object.entries(delivery)
      .filter(([, v]) => v.enabled)
      .map(([key]) => key),
  };
}

export function createAutomationService({
  db,
  settings,
  agentAutomations,
  mailConfigured,
  modelAccess,
}: Pick<ApiRuntime, "db" | "settings" | "agentAutomations" | "mailConfigured" | "modelAccess">) {
  function requireQueue() {
    if (!agentAutomations)
      throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.unavailable");
    return agentAutomations;
  }

  async function checkDependencies(
    tx: DatabaseTransaction,
    definition: Awaited<ReturnType<typeof authorizeAutomation>>,
    email: boolean,
  ) {
    await requireAutomationModel(tx, { settings, modelAccess }, definition);
    if (email && !mailConfigured) throw DomainError.conflict("errors.mailUnavailable");
  }
  const latest = db
    .select({ runId: runs.runId, status: runs.status, startedAt: runs.startedAt })
    .from(runs)
    .innerJoin(threads, eq(threads.id, runs.threadId))
    .where(and(eq(runs.automationId, rules.id), eq(threads.userId, rules.userId)))
    .orderBy(desc(runs.startedAt), desc(runs.runId))
    .limit(1)
    .as("latest");
  function select() {
    return db
      .select({
        rule: rules,
        agentName: agents.name,
        lastRun: { runId: latest.runId, status: latest.status, startedAt: latest.startedAt },
      })
      .from(rules)
      .innerJoin(agents, eq(agents.slug, rules.agentSlug))
      .leftJoinLateral(latest, sql`true`);
  }
  function dto({ rule, agentName, lastRun }: Awaited<ReturnType<typeof select>>[number]) {
    const { userId: _owner, ...publicFields } = rule;
    return {
      ...publicFields,
      runAt: rule.runAt?.toISOString() ?? null,
      agentName,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
      lastTriggeredAt: rule.lastTriggeredAt?.toISOString() ?? null,
      lastSucceededAt: rule.lastSucceededAt?.toISOString() ?? null,
      nextRunAt:
        rule.status === "enabled"
          ? rule.triggerType === "once"
            ? (rule.runAt?.toISOString() ?? null)
            : computeNextRunAt(rule.cronExpression, new Date(), rule.timezone).toISOString()
          : null,
      lastRun: lastRun && {
        ...lastRun,
        status: agentRunStatusSchema.parse(lastRun.status),
        startedAt: new Date(lastRun.startedAt).toISOString(),
      },
    };
  }
  async function detail(actor: AuthzSnapshot, id: number) {
    const [row] = await select().where(owned(actor, id));
    if (!row) throw DomainError.notFound("errors.notFound");
    return dto(row);
  }
  async function locked(tx: DatabaseTransaction, actor: AuthzSnapshot, id: number) {
    const [rule] = await tx.select().from(rules).where(owned(actor, id)).for("update");
    if (!rule) throw DomainError.notFound("errors.notFound");
    return rule;
  }
  async function save(
    actor: AuthzSnapshot,
    change:
      | { input: AgentAutomationInput }
      | { id: number; expectedName?: string; input: AutomationPatch },
  ) {
    const queue = requireQueue();
    const automationPolicy = await loadAgentAutomationPolicy(settings);
    const { before, after } = await db
      .transaction(async (tx) => {
        const previous = "id" in change ? await locked(tx, actor, change.id) : null;
        if (
          "id" in change &&
          change.expectedName !== undefined &&
          previous?.name !== change.expectedName
        )
          throw DomainError.conflict("errors.conflict");
        const input = "id" in change ? { ...previous!, ...change.input } : change.input;
        const once = input.triggerType === "once";
        const runAt = once && input.runAt ? new Date(input.runAt) : null;
        const cronExpression = once ? "" : normalizeAutomationCron(input.cronExpression);
        if (once) {
          if (!runAt || (input.status === "enabled" && runAt.getTime() <= Date.now()))
            throw DomainError.badRequest("validation.agentAutomationTime");
        } else computeNextRunAt(cronExpression, new Date(), input.timezone);
        const definition = await authorizeAutomation(tx, actor, input.agentSlug);
        if (input.status === "enabled")
          await checkDependencies(tx, definition, !!input.delivery.email?.enabled);
        else if (change.input.delivery?.email?.enabled && !mailConfigured)
          throw DomainError.conflict("errors.mailUnavailable");
        if (!previous) {
          // Concurrent creates for one User must observe each other's committed counts.
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${"agent-automations-user:" + actor.userId},0))`,
          );
          if (
            (await tx.$count(rules, eq(rules.userId, actor.userId))) >= automationPolicy.maxPerUser
          )
            throw DomainError.badRequest("errors.invalidInput");
        }
        const values = {
          ...change.input,
          cronExpression,
          runAt,
          consecutiveFailures: 0,
          pausedReason: null,
        };
        const [saved] = previous
          ? await tx
              .update(rules)
              .set({ ...values, updatedAt: new Date() })
              .where(owned(actor, previous.id))
              .returning()
          : await tx
              .insert(rules)
              .values({
                ...input,
                cronExpression,
                runAt,
                userId: actor.userId,
              })
              .returning();
        return { before: previous, after: saved! };
      })
      .catch((error: unknown) => {
        if (extractPgErrorCode(error) === "23505")
          throw DomainError.conflict("errors.automationNameExists");
        throw error;
      });
    await recordCommittedAuditDiff(
      { before: before && audit(before), after: audit(after) },
      before ? 200 : 201,
    );
    await queue.sync(after.id);
    return detail(actor, after.id);
  }
  return {
    detail,
    save,
    async history(actor: AuthzSnapshot, id: number, { page, pageSize, runId }: HistoryQuery) {
      const [rule] = await db.select({ id: rules.id }).from(rules).where(owned(actor, id));
      if (!rule) throw DomainError.notFound("errors.notFound");
      // A migrated rule may have older Threads owned by a different User.
      const where = and(
        eq(runs.automationId, id),
        eq(threads.userId, actor.userId),
        runId ? eq(runs.runId, runId) : undefined,
      );
      const query = db
        .select({
          runId: runs.runId,
          threadId: runs.threadId,
          agentId: threads.agentId,
          status: runs.status,
          startedAt: runs.startedAt,
          finishedAt: runs.finishedAt,
          triggerType: sql<string>`${runs.details}->'automation'->>'triggerType'`,
          skipDelivery: sql<boolean>`(${runs.details}->'automation'->>'skipDelivery')::boolean`,
          failure: sql<string | null>`${runs.details}->>'failure'`,
          summary: sql<string>`coalesce(${runs.details}->>'summary','')`,
          deliveryResults: sql<unknown>`coalesce(${runs.details}->'deliveryResults','[]'::jsonb)`,
          modelId: sql<string | null>`${runs.details}->>'modelId'`,
          modelName: sql<string | null>`${runs.details}->>'modelName'`,
          totalTokens: sql<number | null>`(${runs.details}->'usage'->>'totalTokens')::int`,
          toolNames: sql<unknown>`coalesce(${runs.details}->'toolNames','[]'::jsonb)`,
        })
        .from(runs)
        .innerJoin(threads, eq(threads.id, runs.threadId))
        .where(where);
      const [rows, total] = await Promise.all([
        query
          .orderBy(desc(runs.startedAt), desc(runs.runId))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.$count(
          db
            .select({ id: runs.runId })
            .from(runs)
            .innerJoin(threads, eq(threads.id, runs.threadId))
            .where(where)
            .as("briefings"),
        ),
      ]);
      return {
        items: rows.map((row) =>
          briefing.parse({
            ...row,
            startedAt: new Date(row.startedAt).toISOString(),
            finishedAt: row.finishedAt === null ? null : new Date(row.finishedAt).toISOString(),
            durationMs:
              row.finishedAt === null ? null : Math.max(0, row.finishedAt - row.startedAt),
          }),
        ),
        total,
        page,
        pageSize,
      };
    },
    async options(actor: AuthzSnapshot) {
      const [base, defaultTimezone, policy] = await Promise.all([
        agentAutomationOptions(db, actor),
        settings.get(defaultTimezoneSetting),
        loadAgentAutomationPolicy(settings),
      ]);
      return {
        ...base,
        mailConfigured,
        defaultTimezone,
        defaultTimeoutMs: policy.defaultTimeoutMs,
        defaultApprovalTimeoutMinutes: policy.defaultApprovalTimeoutMinutes,
      };
    },
    async list(
      actor: AuthzSnapshot,
      { keyword, status, agentSlug, page, pageSize }: AutomationQuery,
    ) {
      const where = and(
        eq(rules.userId, actor.userId),
        matchesKeyword(keyword, rules.name, rules.description),
        status ? eq(rules.status, status) : undefined,
        agentSlug ? eq(rules.agentSlug, agentSlug) : undefined,
      );
      const [rows, total] = await Promise.all([
        select()
          .where(where)
          .orderBy(desc(rules.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.$count(rules, where),
      ]);
      return { items: rows.map(dto), total, page, pageSize };
    },
    async remove(actor: AuthzSnapshot, id: number) {
      const queue = requireQueue();
      const [deleted] = await db.delete(rules).where(owned(actor, id)).returning();
      if (!deleted) throw DomainError.notFound("errors.notFound");
      await recordCommittedAuditDiff({ before: audit(deleted) });
      await queue.sync(id);
      return { deleted: true as const };
    },
    async run(actor: AuthzSnapshot, id: number, skipDelivery: boolean) {
      const queue = requireQueue();
      const rule = await db.transaction(async (tx) => {
        const current = await locked(tx, actor, id);
        const definition = await authorizeAutomation(tx, actor, current.agentSlug);
        await checkDependencies(tx, definition, !skipDelivery && !!current.delivery.email?.enabled);
        return current;
      });
      await queue.trigger(rule, skipDelivery);
      recordAuditDiff({ meta: { automationId: id, skipDelivery } });
      return { accepted: true as const };
    },
  };
}
