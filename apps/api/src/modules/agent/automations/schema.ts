import { z } from "@hono/zod-openapi";
import {
  agentAutomationSchema,
  automationFields,
  automationCron,
  automationTimezone,
  automationStatus,
  automationTriggerType,
  automationDeliveryResult,
} from "@tenson/shared";

import { paginationQueryFields } from "../../../lib/http/list-query";
import { agentRunStatusSchema } from "../runs/schema";

export const params = z.object({ id: z.coerce.number().int().positive() });
export const grantParams = params.extend({ grantId: z.coerce.number().int().positive() });
export const grantBody = z.strictObject({ toolName: z.string().min(1).max(256) });
const candidate = grantBody.extend({ riskLevel: z.enum(["write", "destructive"]) });
export const grant = candidate.extend({ id: z.int(), createdAt: z.iso.datetime() });
export const grants = z
  .object({ grants: grant.array(), candidates: candidate.array() })
  .openapi("AgentAutomationGrants");
export const listQuery = z.object({
  ...paginationQueryFields(),
  keyword: z.string().trim().max(100).optional(),
  status: automationStatus.optional(),
  agentSlug: z.string().max(64).optional(),
});
export const previewQuery = z.object({
  expression: automationCron,
  timezone: automationTimezone,
});
export const previewResult = z.object({
  timezone: z.string(),
  nextRuns: z.array(z.iso.datetime()),
});
export const options = z
  .object({
    agents: z.array(z.object({ slug: z.string(), name: z.string() })),
    userEmail: z.string(),
    mailConfigured: z.boolean(),
    defaultTimezone: z.string(),
    defaultTimeoutMs: z.int().positive().optional(),
    defaultApprovalTimeoutMinutes: z.int().positive().optional(),
  })
  .openapi("AgentAutomationOptions");

export const createBody = z
  .strictObject(agentAutomationSchema.shape)
  .openapi("CreateAgentAutomation");
export const updateBody = z
  .strictObject(automationFields.shape)
  .partial()
  .refine((body) => Object.keys(body).length > 0)
  .openapi("UpdateAgentAutomation");
export const statusBody = z.strictObject({ status: automationStatus });
export const runBody = z.strictObject({ skipDelivery: z.boolean().optional() });
export const item = z
  .strictObject({
    ...automationFields.shape,
    id: z.int(),
    agentName: z.string(),
    consecutiveFailures: z.int(),
    pausedReason: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    lastTriggeredAt: z.iso.datetime().nullable(),
    lastSucceededAt: z.iso.datetime().nullable(),
    nextRunAt: z.iso.datetime().nullable(),
    lastRun: z
      .object({ runId: z.string(), status: agentRunStatusSchema, startedAt: z.iso.datetime() })
      .nullable(),
  })
  .openapi("AgentAutomation");
export const page = z
  .object({ items: item.array(), page: z.int(), pageSize: z.int(), total: z.int() })
  .openapi("AgentAutomationPage");
export type AutomationQuery = z.output<typeof listQuery>;
export type AutomationPatch = z.output<typeof updateBody>;

export const historyQuery = z.object({
  ...paginationQueryFields(),
  runId: z.string().min(1).max(256).optional(),
});
export type HistoryQuery = z.output<typeof historyQuery>;
export const briefing = z
  .object({
    runId: z.string(),
    threadId: z.string(),
    agentId: z.string(),
    status: agentRunStatusSchema,
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
    durationMs: z.int().nullable(),
    triggerType: automationTriggerType,
    skipDelivery: z.boolean(),
    failure: z.string().nullable(),
    summary: z.string(),
    deliveryResults: automationDeliveryResult.array(),
    modelId: z.string().nullable(),
    modelName: z.string().nullable(),
    totalTokens: z.int().nullable(),
    toolNames: z.string().array(),
  })
  .openapi("AgentAutomationBriefing");
export const historyPage = z
  .object({ ...page.shape, items: briefing.array() })
  .openapi("AgentAutomationHistory");
