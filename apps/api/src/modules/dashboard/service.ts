import {
  buildDataScopeFilter,
  type Database,
  schema,
  USER_DATA_SCOPE_COLS,
  withDataScope,
} from "@tenson/db";
import { type AuthzSnapshot, hasPermissions, PERMISSIONS } from "@tenson/shared";
import { and, desc, eq, gte, isNull, sql, sum } from "drizzle-orm";

import { awaitingDecision } from "../agent/approvals/batch";
import { activeSession } from "../sessions/service";
import type { DashboardOverviewDto } from "./schema";

const DAY_MS = 24 * 60 * 60 * 1000;

export function buildUtcDaySeries(days: number, now: Date): string[] {
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const series: string[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    series.push(new Date(todayUtc - offset * DAY_MS).toISOString().slice(0, 10));
  }
  return series;
}

export function createDashboardService(db: Database) {
  return {
    async getOverview(
      actor: AuthzSnapshot,
      options: { days: 7 | 30; impersonated: boolean; now?: Date },
    ): Promise<DashboardOverviewDto> {
      const now = options.now ?? new Date();
      const can = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) =>
        hasPermissions(actor.permissions, actor.isSuperAdmin, permission);

      const canListUsers = can(PERMISSIONS.SYSTEM_USER_LIST);
      const canListOnline = can(PERMISSIONS.MONITOR_ONLINE_LIST);
      const canListRuns = can(PERMISSIONS.AGENT_RUN_LIST);
      const canListMetering = can(PERMISSIONS.AGENT_METERING_LIST);
      const canChat = can(PERMISSIONS.AGENT_CHAT) && !options.impersonated;
      const canListAutomations = can(PERMISSIONS.AGENT_AUTOMATION_LIST) && !options.impersonated;
      const canListJobLogs = can(PERMISSIONS.MONITOR_JOB_LOG_LIST);
      const canListWebhooks = can(PERMISSIONS.SYSTEM_WEBHOOK_LIST);
      const canListLoginLogs = can(PERMISSIONS.LOG_LOGIN_LIST);
      const canListAuditLogs = can(PERMISSIONS.LOG_AUDIT_LIST);

      const since24h = new Date(now.getTime() - DAY_MS);
      const since7d = new Date(now.getTime() - 7 * DAY_MS);
      const since7dMs = since7d.getTime();
      const daySeries = buildUtcDaySeries(options.days, now);
      const trendStartDate = new Date(`${daySeries[0]}T00:00:00.000Z`);
      const trendStartMs = trendStartDate.getTime();
      const throughDay = daySeries.at(-1)!;

      const userScope = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
      const runScopeCols = { deptId: schema.agentRuns.deptId, createdBy: schema.agentRuns.userId };

      const [
        usersStats,
        onlineSessions,
        runsStats,
        tokens7d,
        pendingApprovals,
        failedJobs,
        deadLetterWebhooks,
        failedLogins,
        enabledAutomations,
        loginTrend,
        auditTrend,
        runTrend,
        recentAudits,
        recentThreads,
      ] = await Promise.all([
        canListUsers
          ? db
              .select({
                total: sql<number>`count(*)::int`,
                disabled: sql<number>`count(*) filter (where ${schema.sysUsers.banned} = true)::int`,
              })
              .from(schema.sysUsers)
              .where(and(isNull(schema.sysUsers.deletedAt), userScope))
              .then(([row]) => ({ total: row?.total ?? 0, disabled: row?.disabled ?? 0 }))
          : Promise.resolve(null),

        canListOnline
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.sysSessions)
              .innerJoin(schema.sysUsers, eq(schema.sysSessions.userId, schema.sysUsers.id))
              .where(and(activeSession(), isNull(schema.sysUsers.deletedAt), userScope))
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListRuns
          ? db
              .select({
                total: sql<number>`count(*)::int`,
                failed: sql<number>`count(*) filter (where ${schema.agentRuns.status} = 'failed')::int`,
              })
              .from(schema.agentRuns)
              .where(withDataScope(runScopeCols, actor, gte(schema.agentRuns.startedAt, since7dMs)))
              .then(([row]) => ({ total: row?.total ?? 0, failed: row?.failed ?? 0 }))
          : Promise.resolve(null),

        canListMetering
          ? db
              .select({ quantity: sum(schema.usageDailyRollups.quantity) })
              .from(schema.usageDailyRollups)
              .where(
                and(
                  buildDataScopeFilter(
                    {
                      deptId: schema.usageDailyRollups.deptId,
                      createdBy: schema.usageDailyRollups.userId,
                    },
                    actor,
                  ),
                  eq(schema.usageDailyRollups.metricCode, "ai.tokens"),
                  gte(schema.usageDailyRollups.day, sql`${throughDay}::date - 6::int`),
                  sql`${schema.usageDailyRollups.day} <= ${throughDay}::date`,
                ),
              )
              .then(([row]) => Number(row?.quantity ?? 0))
          : Promise.resolve(null),

        canChat || canListRuns
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.agentInterrupts)
              .innerJoin(schema.agentRuns, eq(schema.agentInterrupts.runId, schema.agentRuns.runId))
              .where(
                and(
                  awaitingDecision,
                  canChat
                    ? eq(schema.agentRuns.userId, actor.userId)
                    : buildDataScopeFilter(runScopeCols, actor),
                ),
              )
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListJobLogs
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.sysJobLogs)
              .where(
                and(
                  eq(schema.sysJobLogs.status, "failed"),
                  gte(schema.sysJobLogs.startedAt, since24h),
                ),
              )
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListWebhooks
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.sysWebhookDeliveries)
              .where(
                and(
                  eq(schema.sysWebhookDeliveries.status, "dead_letter"),
                  gte(schema.sysWebhookDeliveries.createdAt, since24h),
                ),
              )
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListLoginLogs
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.sysLoginLogs)
              .where(
                and(
                  eq(schema.sysLoginLogs.status, "failure"),
                  gte(schema.sysLoginLogs.createdAt, since24h),
                ),
              )
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListAutomations
          ? db
              .select({ count: sql<number>`count(*)::int` })
              .from(schema.agentAutomations)
              .where(
                and(
                  eq(schema.agentAutomations.userId, actor.userId),
                  eq(schema.agentAutomations.status, "enabled"),
                ),
              )
              .then(([row]) => row?.count ?? 0)
          : Promise.resolve(null),

        canListLoginLogs
          ? db
              .select({
                day: sql<string>`to_char(${schema.sysLoginLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
                count: sql<number>`count(*)::int`,
              })
              .from(schema.sysLoginLogs)
              .where(gte(schema.sysLoginLogs.createdAt, trendStartDate))
              .groupBy(
                sql`to_char(${schema.sysLoginLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
              )
              .then((rows) => new Map(rows.map((row) => [row.day, row.count])))
          : Promise.resolve(null),

        canListAuditLogs
          ? db
              .select({
                day: sql<string>`to_char(${schema.sysAuditLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
                count: sql<number>`count(*)::int`,
              })
              .from(schema.sysAuditLogs)
              .where(gte(schema.sysAuditLogs.createdAt, trendStartDate))
              .groupBy(
                sql`to_char(${schema.sysAuditLogs.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
              )
              .then((rows) => new Map(rows.map((row) => [row.day, row.count])))
          : Promise.resolve(null),

        canListRuns
          ? db
              .select({
                day: sql<string>`to_char(to_timestamp(${schema.agentRuns.startedAt} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
                count: sql<number>`count(*)::int`,
              })
              .from(schema.agentRuns)
              .where(
                withDataScope(runScopeCols, actor, gte(schema.agentRuns.startedAt, trendStartMs)),
              )
              .groupBy(
                sql`to_char(to_timestamp(${schema.agentRuns.startedAt} / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`,
              )
              .then((rows) => new Map(rows.map((row) => [row.day, row.count])))
          : Promise.resolve(null),

        canListAuditLogs
          ? db
              .select({
                id: schema.sysAuditLogs.id,
                action: schema.sysAuditLogs.action,
                actorName: schema.sysUsers.name,
                username: schema.sysUsers.username,
                statusCode: schema.sysAuditLogs.statusCode,
                createdAt: schema.sysAuditLogs.createdAt,
              })
              .from(schema.sysAuditLogs)
              .leftJoin(schema.sysUsers, eq(schema.sysAuditLogs.userId, schema.sysUsers.id))
              .orderBy(desc(schema.sysAuditLogs.createdAt), desc(schema.sysAuditLogs.id))
              .limit(5)
              .then((rows) =>
                rows.map((row) => ({
                  id: row.id,
                  action: row.action,
                  actorName: row.actorName ?? null,
                  username: row.username ?? null,
                  statusCode: row.statusCode,
                  createdAt: row.createdAt.toISOString(),
                })),
              )
          : Promise.resolve(null),

        canChat
          ? db
              .select({
                id: schema.agentThreads.id,
                agentId: schema.agentThreads.agentId,
                title: schema.agentThreads.title,
                updatedAt: schema.agentThreads.updatedAt,
              })
              .from(schema.agentThreads)
              .where(
                and(
                  eq(schema.agentThreads.userId, actor.userId),
                  eq(schema.agentThreads.runtimeMode, "chat"),
                  isNull(schema.agentThreads.archivedAt),
                ),
              )
              .orderBy(desc(schema.agentThreads.updatedAt))
              .limit(5)
              .then((rows) =>
                rows.map((row) => ({
                  id: row.id,
                  agentId: row.agentId,
                  title: row.title,
                  updatedAt: row.updatedAt.toISOString(),
                })),
              )
          : Promise.resolve(null),
      ]);

      const hasTrend = loginTrend !== null || auditTrend !== null || runTrend !== null;
      const trend = hasTrend
        ? daySeries.map((date) => ({
            date,
            logins: loginTrend ? (loginTrend.get(date) ?? 0) : null,
            audits: auditTrend ? (auditTrend.get(date) ?? 0) : null,
            agentRuns: runTrend ? (runTrend.get(date) ?? 0) : null,
          }))
        : [];

      const hasAgent = runsStats !== null || tokens7d !== null || pendingApprovals !== null;
      const hasAlerts = failedJobs !== null || deadLetterWebhooks !== null || failedLogins !== null;

      return {
        days: options.days,
        users: usersStats
          ? {
              total: usersStats.total,
              disabled: usersStats.disabled,
              onlineSessions,
            }
          : null,
        agent: hasAgent
          ? {
              runs7d: runsStats ? runsStats.total : null,
              failedRuns7d: runsStats ? runsStats.failed : null,
              tokens7d,
              pendingApprovals,
            }
          : null,
        alerts24h: hasAlerts
          ? {
              failedJobs,
              deadLetterWebhooks,
              failedLogins,
            }
          : null,
        automations: enabledAutomations !== null ? { enabledCount: enabledAutomations } : null,
        trend,
        recentAudits,
        recentThreads,
      };
    },
  };
}
