import { ALL_PERMISSION_CODES, type PermissionCode, validationMessage } from "@workspace/shared";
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
  .record(
    z
      .string()
      .trim()
      .min(1, validationMessage("validation.mcpAuthHeaderNameRequired"))
      .max(128, validationMessage("validation.mcpAuthHeaderNameMax"))
      .regex(HEADER_NAME_REGEX, validationMessage("validation.mcpAuthHeaderNameFormat")),
    z
      .string()
      .min(1, validationMessage("validation.mcpAuthHeaderValueRequired"))
      .max(4096, validationMessage("validation.mcpAuthHeaderValueMax")),
  )
  .refine(
    (headers) => Object.keys(headers).length <= 20,
    validationMessage("validation.mcpAuthHeadersMax"),
  );

const mcpSlugSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.mcpSlugRequired"))
  .max(64, validationMessage("validation.mcpSlugMax"))
  .regex(SLUG_REGEX, validationMessage("validation.mcpSlugFormat"));

const mcpNameSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.mcpNameRequired"))
  .max(128, validationMessage("validation.mcpNameMax"));

const mcpDescriptionSchema = z
  .string()
  .trim()
  .max(512, validationMessage("validation.mcpDescriptionMax"));

const mcpUrlSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.mcpUrlRequired"))
  .max(2048, validationMessage("validation.mcpUrlMax"));

const mcpTimeoutMsSchema = z
  .number()
  .int(validationMessage("validation.mcpTimeoutRange"))
  .min(1_000, validationMessage("validation.mcpTimeoutRange"))
  .max(30_000, validationMessage("validation.mcpTimeoutRange"));

export const mcpServerSlugParamSchema = z.object({
  slug: mcpSlugSchema,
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
    slug: mcpSlugSchema,
    name: mcpNameSchema,
    description: mcpDescriptionSchema.nullable().optional(),
    transport: mcpTransportSchema,
    url: mcpUrlSchema,
    authHeaders: mcpAuthHeadersInputSchema.optional(),
    requiredPermissions: z.array(permissionCodeSchema).max(64).default([]),
    agentIds: z
      .array(z.enum(["copilot"]))
      .min(1)
      .max(1)
      .default(["copilot"]),
    timeoutMs: mcpTimeoutMsSchema.default(10_000),
  })
  .openapi("CreateAgentMcpServerBody");

export const updateMcpServerBodySchema = z
  .strictObject({
    name: mcpNameSchema,
    description: mcpDescriptionSchema.nullable().optional(),
    transport: mcpTransportSchema,
    url: mcpUrlSchema,
    authHeaders: mcpAuthHeadersInputSchema.optional(),
    clearAuthHeaders: z.boolean().optional(),
    requiredPermissions: z.array(permissionCodeSchema).max(64),
    agentIds: z
      .array(z.enum(["copilot"]))
      .min(1)
      .max(1)
      .default(["copilot"]),
    toolPolicy: z.array(mcpToolPolicyEntrySchema).max(200),
    timeoutMs: mcpTimeoutMsSchema,
    status: mcpStatusSchema,
  })
  .refine(
    (data) =>
      !(data.clearAuthHeaders && data.authHeaders && Object.keys(data.authHeaders).length > 0),
    {
      path: ["clearAuthHeaders"],
      message: validationMessage("validation.mcpAuthHeadersConflict"),
    },
  )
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
