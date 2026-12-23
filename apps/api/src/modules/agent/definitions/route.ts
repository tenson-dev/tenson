import { createRoute, z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import { delegationDepth, delegationsPerRun, PERMISSIONS } from "@tenson/shared";
import { desc } from "drizzle-orm";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthzContext } from "../../../middlewares/auth";
import { modelScenes, sceneSettings } from "../models/schema";
import { agentIds, agentSlug, visibleTo } from "./access";
import { createDefinitionService } from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const table = schema.agentDefinitions;
const params = z.object({ slug: agentSlug });
const summary = params.extend({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(1024),
});
const fields = summary
  .omit({ slug: true })
  .extend({
    status: z.enum(["active", "disabled"]),
    systemPrompt: z.string().trim().max(32768),
    modelConfig: modelScenes.shape.chat.nullable(),
    tools: z.array(z.string()).refine((names) => new Set(names).size === names.length),
    skillIds: z.array(z.int().positive()),
    knowledgeBaseIds: z.array(z.int().positive()).refine((ids) => new Set(ids).size === ids.length),
    mcpServerIds: z.array(z.int().positive()),
    codeModeEnabled: z.boolean().default(false),
    departmentAuditSkill: z.boolean(),
    delegateAgentSlugs: agentIds,
    maxDelegationDepth: delegationDepth,
    maxDelegationsPerRun: delegationsPerRun,
    stopAfterWrite: z.boolean().nullable().optional().default(null),
    allowedRoleIds: z.array(z.int().positive()),
  })
  .strict();
export type DefinitionFields = z.output<typeof fields>;
const definition = fields
  .extend({ slug: agentSlug, isBuiltin: z.boolean() })
  .openapi("AgentDefinition");
const available = createRoute({
  method: "get",
  path: "/api/agents/available",
  tags,
  summary: "List visible agents for conversation",
  responses: { 200: jsonResponse("Available agents", z.array(summary)), ...errors },
});
const list = createRoute({
  method: "get",
  path: "/api/agents/definitions",
  tags,
  summary: "List Agent Definitions",
  responses: { 200: jsonResponse("Definitions", z.array(definition)), ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/definitions/{slug}",
  tags,
  summary: "Delete an Agent Definition",
  request: { params },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});

const choice = z.object({ id: z.int(), name: z.string() });
const options = createRoute({
  method: "get",
  path: "/api/agents/definitions/options",
  tags,
  summary: "List permitted Agent Definition choices",
  responses: {
    200: jsonResponse(
      "Options",
      z
        .object({
          agents: z.array(
            summary.pick({ slug: true, name: true }).extend({ status: z.literal("active") }),
          ),
          roles: z.array(choice),
          skills: z.array(choice),
          knowledgeBases: z.array(choice),
          mcpServers: z.array(choice),
          tools: z.array(z.string()),
          sandboxEnabled: z.boolean(),
          codeModeEnabled: z.boolean(),
          departmentAuditSkill: z.boolean(),
          models: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              displayName: z.string(),
              provider: z.string(),
            }),
          ),
          reasoningEfforts: sceneSettings.shape.reasoningEfforts,
        })
        .openapi("AgentDefinitionOptions"),
    ),
    ...errors,
  },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/definitions",
  tags,
  summary: "Create an Agent Definition",
  request: { body: requiredJsonBody(fields.extend({ slug: agentSlug })) },
  responses: { 201: jsonResponse("Created", definition), ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/definitions/{slug}",
  tags,
  summary: "Update an Agent Definition",
  request: { params, body: requiredJsonBody(fields) },
  responses: { 200: jsonResponse("Updated", definition), ...errors },
});
export const definitionRouteContracts = [available, list, options, create, update, remove];

export function createDefinitionRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const { db } = runtime;
  router.openapi(
    {
      ...available,
      middleware: runtime.protect({ permission: PERMISSIONS.AGENT_CHAT, blockImpersonation: true }),
    },
    async (c) => {
      c.header("Cache-Control", "private, no-store");
      return c.json(
        await db
          .select({ slug: table.slug, name: table.name, description: table.description })
          .from(table)
          .where(visibleTo(requireAuthzContext(c)))
          .orderBy(desc(table.isBuiltin), table.name),
        200,
      );
    },
  );

  const service = createDefinitionService(runtime);
  const read = runtime.protect({
    permission: PERMISSIONS.AGENT_DEFINITION_LIST,
    blockImpersonation: true,
  });
  router.openapi({ ...list, middleware: read }, async (c) =>
    c.json(await service.list(requireAuthzContext(c)), 200),
  );
  router.openapi({ ...options, middleware: read }, async (c) =>
    c.json(await service.choices(requireAuthzContext(c)), 200),
  );
  router.openapi(
    {
      ...create,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_DEFINITION_CREATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_DEFINITION_CREATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const { slug, ...input } = c.req.valid("json");
      return c.json((await service.write(requireAuthzContext(c), slug, "create", input))!, 201);
    },
  );
  router.openapi(
    {
      ...update,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_DEFINITION_UPDATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_DEFINITION_UPDATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      return c.json(
        (await service.write(
          requireAuthzContext(c),
          c.req.valid("param").slug,
          "update",
          c.req.valid("json"),
        ))!,
        200,
      );
    },
  );
  router.openapi(
    {
      ...remove,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_DEFINITION_DELETE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_DEFINITION_DELETE, omitRequestBody: true },
      }),
    },
    async (c) => {
      await service.write(requireAuthzContext(c), c.req.valid("param").slug, "delete");
      return c.json({ deleted: true as const }, 200);
    },
  );
  return router;
}
