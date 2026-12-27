import { z } from "@hono/zod-openapi";

export const dashboardOverviewQuerySchema = z.object({
  days: z.enum(["7", "30"]).default("7"),
});

export const dashboardUsersSummarySchema = z.object({
  total: z.number().int(),
  disabled: z.number().int(),
  onlineSessions: z.number().int().nullable(),
});

export const dashboardAgentSummarySchema = z.object({
  runs7d: z.number().int().nullable(),
  failedRuns7d: z.number().int().nullable(),
  tokens7d: z.number().int().nullable(),
  pendingApprovals: z.number().int().nullable(),
});

export const dashboardAlertsSummarySchema = z.object({
  failedJobs: z.number().int().nullable(),
  deadLetterWebhooks: z.number().int().nullable(),
  failedLogins: z.number().int().nullable(),
});

export const dashboardAutomationsSummarySchema = z.object({
  enabledCount: z.number().int(),
});

export const dashboardTrendPointSchema = z.object({
  date: z.string(),
  logins: z.number().int().nullable(),
  audits: z.number().int().nullable(),
  agentRuns: z.number().int().nullable(),
});

export const dashboardRecentAuditSchema = z.object({
  id: z.number().int(),
  action: z.string(),
  actorName: z.string().nullable(),
  username: z.string().nullable(),
  statusCode: z.number().int(),
  createdAt: z.string(),
});

export const dashboardRecentThreadSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  title: z.string(),
  updatedAt: z.string(),
});

export const dashboardOverviewResponseSchema = z
  .object({
    days: z.number().int(),
    users: dashboardUsersSummarySchema.nullable(),
    agent: dashboardAgentSummarySchema.nullable(),
    alerts24h: dashboardAlertsSummarySchema.nullable(),
    automations: dashboardAutomationsSummarySchema.nullable(),
    trend: z.array(dashboardTrendPointSchema),
    recentAudits: z.array(dashboardRecentAuditSchema).nullable(),
    recentThreads: z.array(dashboardRecentThreadSchema).nullable(),
  })
  .openapi("DashboardOverviewResponse");

export type DashboardOverviewDto = z.infer<typeof dashboardOverviewResponseSchema>;
