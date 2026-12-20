import {
  mcpHeaderName,
  mcpCustomHeaderName,
  mcpHeaderValue,
  ALL_PERMISSION_CODES,
  type PermissionCode,
  validationMessage,
} from "@tenson/shared";
import { z } from "zod";

import { agentIds } from "../definitions/access";
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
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

const headers = (name: typeof mcpHeaderName) =>
  z
    .record(name, mcpHeaderValue)
    .refine(
      (headers) => Object.keys(headers).length <= 20,
      validationMessage("validation.mcpAuthHeadersMax"),
    );

const authMode = z.enum(["none", "header"]);
const connectionHeaders = {
  authMode: authMode.optional(),
  authHeaderName: mcpHeaderName.optional(),
  authHeaderValue: mcpHeaderValue.optional(),
  authHeaders: headers(mcpHeaderName).optional(),
  customHeaders: headers(mcpCustomHeaderName).optional(),
};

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
    authMode,
    authHeaderName: z.string().nullable(),
    customHeaders: z.record(z.string(), z.string()),
    authHeaderNames: z.array(z.string()),
    requiredPermissions: z.array(permissionCodeSchema),
    agentIds,
    toolPolicy: z.array(mcpToolPolicyEntrySchema),
    timeoutMs: z.number().int(),
    status: mcpStatusSchema,
    lastTestedAt: z.string().nullable(),
    lastTestError: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("AgentMcpServer");

// 导出只接受明确列出的配置字段，新增服务字段和远端发现的输入示例不会自动进入清单。
const exportedServer = mcpServerItemSchema
  .pick({
    slug: true,
    name: true,
    description: true,
    transport: true,
    url: true,
    authMode: true,
    authHeaderName: true,
    authHeaderNames: true,
    customHeaders: true,
    timeoutMs: true,
    requiredPermissions: true,
    agentIds: true,
  })
  .extend({
    toolPolicy: z.array(
      mcpToolPolicyEntrySchema
        .pick({
          name: true,
          enabled: true,
          riskLevel: true,
          description: true,
        })
        .strip(),
    ),
  });

export const mcpExportSchema = z
  .object({
    exportedAt: z.string(),
    servers: z.array(exportedServer),
  })
  .openapi("AgentMcpExport");

export const createMcpServerBodySchema = z
  .strictObject({
    slug: mcpSlugSchema,
    name: mcpNameSchema,
    description: mcpDescriptionSchema.nullable().optional(),
    transport: mcpTransportSchema,
    url: mcpUrlSchema,
    ...connectionHeaders,
    requiredPermissions: z.array(permissionCodeSchema).max(64).default([]),
    agentIds: agentIds.default(["copilot"]),
    status: mcpStatusSchema.default("disabled"),
    timeoutMs: mcpTimeoutMsSchema.default(10_000),
  })
  .openapi("CreateAgentMcpServerBody");

export const updateMcpServerBodySchema = z
  .strictObject({
    name: mcpNameSchema,
    description: mcpDescriptionSchema.nullable().optional(),
    transport: mcpTransportSchema,
    url: mcpUrlSchema,
    ...connectionHeaders,
    clearAuthSecret: z.boolean().optional(),
    clearAuthHeaders: z.boolean().optional(),
    requiredPermissions: z.array(permissionCodeSchema).max(64),
    agentIds: agentIds.default(["copilot"]),
    toolPolicy: z.array(mcpToolPolicyEntrySchema).max(200),
    timeoutMs: mcpTimeoutMsSchema,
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
