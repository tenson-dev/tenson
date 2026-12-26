import { z } from "@hono/zod-openapi";
import {
  automationDeliveryResult,
  automationTriggerType,
  sandboxExecution,
  delegationTrace,
  dataScopeSchema,
  knowledgeSourcesSchema,
  agentModelApis,
  modelFallbackReasons,
} from "@tenson/shared";

import { paginationQueryFields, sortOrderSchema } from "../../../lib/http/list-query";

const isoDateQuerySchema = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

export const agentRunStatusSchema = z.enum([
  "running",
  "interrupted",
  "completed",
  "failed",
  "aborted",
]);

export const agentInterruptStatusSchema = z.enum(["pending", "resolved", "cancelled"]);

export const agentRunIdParamSchema = z.object({
  runId: z.string().trim().min(1).max(128),
});

export const listAgentRunsQuerySchema = z.object({
  ...paginationQueryFields(),
  automationId: z.coerce.number().int().positive().optional(),
  keyword: z.string().trim().max(100).optional(),
  status: agentRunStatusSchema.optional(),
  hasInterrupts: z.enum(["true", "false"]).optional(),
  startAt: isoDateQuerySchema.optional(),
  endAt: isoDateQuerySchema.optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["startedAt", "finishedAt", "status"]).default("startedAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export const agentRunItemSchema = z
  .object({
    runId: z.string(),
    parentRunId: z.string().nullable(),
    automationId: z.int().positive().nullable(),
    automationName: z.string().nullable(),
    triggerType: automationTriggerType.nullable(),
    skipDelivery: z.boolean(),
    deliveryResults: z.array(automationDeliveryResult),
    threadId: z.string(),
    threadTitle: z.string(),
    threadDeleted: z.boolean(),
    definitionVersionNumber: z.int().nullable(),
    agentId: z.string(),
    status: agentRunStatusSchema,
    userId: z.string(),
    userName: z.string().nullable(),
    username: z.string().nullable(),
    userArchived: z.boolean(),
    deptId: z.number().int().nullable(),
    deptName: z.string().nullable(),
    startedAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
    traceId: z.string().nullable(),
    interruptCount: z.number().int().nonnegative(),
    pendingInterruptCount: z.number().int().nonnegative(),
    approvedInterruptCount: z.number().int().nonnegative(),
    rejectedInterruptCount: z.number().int().nonnegative(),
    cancelledInterruptCount: z.number().int().nonnegative(),
  })
  .openapi("AgentRunItem");

export const agentInterruptItemSchema = z
  .object({
    interruptId: z.string(),
    runId: z.string(),
    kind: z.string().nullable(),
    toolCallId: z.string().nullable(),
    toolName: z.string().nullable(),
    status: agentInterruptStatusSchema,
    originalArgs: z.unknown().nullable(),
    editedArgs: z.unknown().nullable(),
    decision: z.string().nullable(),
    decisionReason: z.string().nullable(),
    approverId: z.string().nullable(),
    approverName: z.string().nullable(),
    approverUsername: z.string().nullable(),
    approverArchived: z.boolean(),
    requestedAt: z.iso.datetime(),
    resolvedAt: z.iso.datetime().nullable(),
    expiresAt: z.iso.datetime().nullable(),
    notifiedAt: z.iso.datetime().nullable(),
    decidedAt: z.iso.datetime().nullable(),
  })
  .openapi("AgentInterruptItem");

export const runModelSchema = z.object({
  modelId: z.string(),
  modelName: z.string().optional(),
  connectionId: z.string().optional(),
  api: z.enum(agentModelApis).optional(),
  fallbacks: z
    .array(
      z.object({
        modelId: z.string(),
        reason: z.enum(modelFallbackReasons),
      }),
    )
    .default([]),
});

export const authorizationSummarySchema = z.object({
  userId: z.string(),
  deptId: z.int().nullable(),
  deptName: z.string().nullable(),
  isSuperAdmin: z.boolean(),
  roleCodes: z.array(z.string()),
  dataScopes: z.array(
    z.object({ roleCode: z.string(), dataScope: dataScopeSchema, customDeptCount: z.int() }),
  ),
  authChannel: z.enum(["session", "api_key", "automation"]),
  apiKeyId: z.string().nullable(),
  automationId: z.int().nullable(),
  apiKeyScoped: z.boolean(),
  permissionCount: z.int(),
});

const evidenceFields = {
  sequence: z.int(),
  toolCallId: z.string(),
  delegationPath: z.array(z.string()),
  agentSlug: z.string(),
  definitionVersionNumber: z.int(),
};
export const toolCallSchema = z.object({
  ...evidenceFields,
  toolName: z.string(),
  kind: z.enum(["builtin", "mcp", "skill", "sandbox", "delegation"]),
  riskLevel: z.string().nullable(),
  status: z.string(),
  durationMs: z.int(),
  fromCache: z.boolean(),
  interruptId: z.string().nullable(),
  argsSummary: z.unknown().nullable(),
  argsTruncated: z.boolean(),
  argsOriginalBytes: z.int().nullable(),
  outputSummary: z.unknown().nullable(),
  outputTruncated: z.boolean(),
  outputOriginalBytes: z.int().nullable(),
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
});
export const retrievalSchema = knowledgeSourcesSchema.shape.sources.element.extend({
  ...evidenceFields,
  knowledgeBaseName: z.string(),
  excerpt: z.string().nullable(),
  excerptRedacted: z.boolean(),
});

const chainItemSchema = agentRunItemSchema
  .pick({
    runId: true,
    parentRunId: true,
    status: true,
    startedAt: true,
    finishedAt: true,
    definitionVersionNumber: true,
  })
  .extend({ isCurrent: z.boolean() });

export const agentRunDetailSchema = agentRunItemSchema
  .extend({
    definitionId: z.int().nullable(),
    definitionVersionId: z.int().nullable(),
    authzSnapshot: authorizationSummarySchema.nullable(),
    toolCalls: z.array(toolCallSchema),
    retrievals: z.array(retrievalSchema),
    chain: z.array(chainItemSchema),
    sandboxExecutions: z.array(sandboxExecution),
    traceUrl: z.string().nullable(),
    model: runModelSchema.optional(),
    delegations: z.array(delegationTrace).optional(),
    interrupts: z.array(agentInterruptItemSchema),
  })
  .openapi("AgentRunDetail");

export const listAgentRunsResponseSchema = z
  .object({
    items: z.array(agentRunItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("ListAgentRunsResponse");

export type AgentRunStatus = z.output<typeof agentRunStatusSchema>;
export type ListAgentRunsQuery = z.output<typeof listAgentRunsQuerySchema>;
export type AgentRunItemDto = z.output<typeof agentRunItemSchema>;
export type AgentInterruptItemDto = z.output<typeof agentInterruptItemSchema>;
export type AgentRunDetailDto = z.output<typeof agentRunDetailSchema>;
export type ListAgentRunsResponseDto = z.output<typeof listAgentRunsResponseSchema>;

// Only evidence fields belong in the attachment. Thread titles, live profile
// names, trace URLs and credential identifiers stay out of the export.
export const exportedRunSchema = agentRunDetailSchema
  .pick({
    runId: true,
    parentRunId: true,
    threadId: true,
    threadDeleted: true,
    agentId: true,
    definitionId: true,
    definitionVersionId: true,
    definitionVersionNumber: true,
    startedAt: true,
    finishedAt: true,
    status: true,
    durationMs: true,
    traceId: true,
    toolCalls: true,
    retrievals: true,
    delegations: true,
    sandboxExecutions: true,
    model: true,
  })
  .extend({
    authzSnapshot: authorizationSummarySchema
      .omit({ apiKeyId: true, apiKeyScoped: true })
      .extend({
        scopeNarrowed: z.boolean(),
      })
      .nullable(),
    interrupts: z.array(
      agentInterruptItemSchema.pick({
        interruptId: true,
        kind: true,
        toolCallId: true,
        toolName: true,
        status: true,
        originalArgs: true,
        editedArgs: true,
        decision: true,
        decisionReason: true,
        approverId: true,
        requestedAt: true,
        decidedAt: true,
        resolvedAt: true,
      }),
    ),
  });

export const runBundleSchema = z
  .strictObject({
    meta: z.strictObject({
      schemaVersion: z.literal(1),
      exportedAt: z.iso.datetime(),
      primaryRunId: z.string(),
      chainedRunCount: z.int().positive(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    runs: z.array(exportedRunSchema),
  })
  .openapi("AgentRunEvidenceBundle");
export type RunBundle = z.output<typeof runBundleSchema>;
