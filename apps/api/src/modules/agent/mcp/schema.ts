import { ALL_PERMISSION_CODES, type PermissionCode } from "@workspace/shared";
import { z } from "zod";

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const permissionCodeSchema = z.enum(ALL_PERMISSION_CODES as [PermissionCode, ...PermissionCode[]]);

export const mcpTransportSchema = z.enum(["http", "sse"]);
export const mcpStatusSchema = z.enum(["active", "disabled"]);
export const mcpToolRiskLevelSchema = z.enum(["read", "write"]);

export const mcpToolPolicyEntrySchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  enabled: z.boolean(),
  riskLevel: mcpToolRiskLevelSchema,
  description: z.string().max(1024).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  discoveredAt: z.string().max(64).optional(),
});

export const mcpAuthHeadersInputSchema = z
  .record(z.string().trim().min(1).max(128).regex(HEADER_NAME_REGEX), z.string().min(1).max(4096))
  .refine((headers) => Object.keys(headers).length <= 20, {
    message: "At most 20 custom auth headers are allowed.",
  });

export const mcpServerSlugParamSchema = z.object({
  slug: z.string().trim().min(1).max(64).regex(SLUG_REGEX),
});

export const mcpServerItemSchema = z
  .object({
    id: z.number().int(),
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    transport: mcpTransportSchema,
    url: z.string(),
    authHeaderNames: z.array(z.string()),
    requiredPermissions: z.array(permissionCodeSchema),
    agentIds: z.array(z.enum(["copilot"])),
    toolPolicy: z.array(mcpToolPolicyEntrySchema),
    timeoutMs: z.number().int(),
    status: mcpStatusSchema,
    lastTestedAt: z.string().nullable(),
    lastTestError: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("AgentMcpServer");

export const createMcpServerBodySchema = z
  .strictObject({
    slug: z.string().trim().min(1).max(64).regex(SLUG_REGEX),
    name: z.string().trim().min(1).max(128),
    description: z.string().trim().max(512).nullable().optional(),
    transport: mcpTransportSchema,
    url: z.string().trim().min(1).max(2048),
    authHeaders: mcpAuthHeadersInputSchema.optional(),
    requiredPermissions: z.array(permissionCodeSchema).max(64).default([]),
    agentIds: z
      .array(z.enum(["copilot"]))
      .min(1)
      .max(1)
      .default(["copilot"]),
    timeoutMs: z.number().int().min(1_000).max(30_000).default(10_000),
  })
  .openapi("CreateAgentMcpServerBody");

export const updateMcpServerBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(128),
    description: z.string().trim().max(512).nullable().optional(),
    transport: mcpTransportSchema,
    url: z.string().trim().min(1).max(2048),
    authHeaders: mcpAuthHeadersInputSchema.optional(),
    clearAuthHeaders: z.boolean().optional(),
    requiredPermissions: z.array(permissionCodeSchema).max(64),
    agentIds: z
      .array(z.enum(["copilot"]))
      .min(1)
      .max(1)
      .default(["copilot"]),
    toolPolicy: z.array(mcpToolPolicyEntrySchema).max(200),
    timeoutMs: z.number().int().min(1_000).max(30_000),
    status: mcpStatusSchema,
  })
  .openapi("UpdateAgentMcpServerBody");

export const discoveredMcpToolSchema = z
  .object({
    name: z.string(),
    description: z.string(),
    inputSchema: z.record(z.string(), z.unknown()),
    enabled: z.boolean(),
    riskLevel: mcpToolRiskLevelSchema,
    previouslyConfigured: z.boolean(),
  })
  .openapi("DiscoveredMcpTool");

export const testMcpServerResponseSchema = z
  .object({
    ok: z.boolean(),
    testedAt: z.string(),
    error: z.string().nullable(),
    tools: z.array(discoveredMcpToolSchema),
  })
  .openapi("TestAgentMcpServerResponse");

export type McpServerItemDto = z.output<typeof mcpServerItemSchema>;
export type CreateMcpServerBody = z.output<typeof createMcpServerBodySchema>;
export type UpdateMcpServerBody = z.output<typeof updateMcpServerBodySchema>;
export type TestMcpServerResponseDto = z.output<typeof testMcpServerResponseSchema>;
