import { createRoute, z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import { delegationDepth, delegationsPerRun, PERMISSIONS } from "@tenson/shared";
import { desc } from "drizzle-orm";

import { localizeError } from "../../../lib/errors";
import { getRequestPreferences } from "../../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { modelScenes, sceneSettings } from "../models/schema";
import { delegateSlugs, agentSlug, visibleTo } from "./access";
import { createDefinitionService, DriftError } from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const table = schema.agentDefinitions;
const params = z.object({ slug: agentSlug });
const summary = params.extend({
  name: z.string().trim().min(1).max(128),
  description: z.string().trim().max(1024),
});
const ids = z.array(z.int().positive()).refine((values) => new Set(values).size === values.length);
const metadata = summary
  .omit({ slug: true })
  .extend({ status: z.enum(["active", "disabled"]), allowedRoleIds: ids })
  .strict();
const behavior = z.strictObject({
  systemPrompt: z.string().trim().max(32768),
  modelConfig: modelScenes.shape.chat,
  tools: z.array(z.string()).refine((names) => new Set(names).size === names.length),
  skillIds: ids,
  knowledgeBaseIds: ids,
  mcpServerIds: ids,
  codeModeEnabled: z.boolean().default(false),
  departmentAuditSkill: z.boolean(),
  delegateAgentSlugs: delegateSlugs,
  maxDelegationDepth: delegationDepth,
  maxDelegationsPerRun: delegationsPerRun,
  stopAfterWrite: z.boolean().nullable().optional().default(null),
});
const note = z.string().trim().max(1024).default("");
const fields = metadata.extend({
  ...behavior.shape,
  mode: z.enum(["draft", "publish"]).default("publish"),
  releaseNote: note,
});
const names = z.record(z.string(), z.string());
const labels = z.object({ models: names, knowledgeBases: names, skills: names, mcpServers: names });
const config = behavior
  .extend({ modelName: z.string().nullable(), bindingSnapshots: labels })
  .openapi("AgentDefinitionConfig");
const versionInfo = z.object({
  versionNumber: z.int(),
  createdAt: z.iso.datetime(),
  createdBy: z.string().nullable(),
  releaseNote: z.string(),
  rolledBackFromVersion: z.int().nullable(),
});
const version = versionInfo.extend({ config }).openapi("AgentDefinitionVersion");
const definition = metadata
  .extend({
    slug: agentSlug,
    isBuiltin: z.boolean(),
    publishedVersion: z.union([version, z.null()]),
    draft: z.union([config, z.null()]),
  })
  .openapi("AgentDefinition");
export type DefinitionFields = z.output<typeof fields>;
export type Metadata = z.output<typeof metadata>;
const available = createRoute({
  method: "get",
  path: "/api/agents/available",
  tags,
  summary: "List available agents",
  description: "List visible agents for conversation",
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
  summary: "Delete agent definition",
  request: { params },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});

const choice = z.object({ id: z.int(), name: z.string() });
const options = createRoute({
  method: "get",
  path: "/api/agents/definitions/options",
  tags,
  summary: "List definition options",
  description: "List permitted Agent Definition choices",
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
              api: z.enum(schema.agentModelApis).nullable().optional(),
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
  summary: "Create agent definition",
  request: { body: requiredJsonBody(fields.extend({ slug: agentSlug })) },
  responses: { 201: jsonResponse("Created", definition), ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/definitions/{slug}",
  tags,
  summary: "Update agent definition",
  request: { params, body: requiredJsonBody(fields) },
  responses: { 200: jsonResponse("Updated", definition), ...errors },
});

const changed = { 200: jsonResponse("Updated", definition), ...errors };
const changeMetadata = createRoute({
  method: "patch",
  path: "/api/agents/definitions/{slug}",
  tags,
  summary: "Update operational metadata",
  request: { params, body: requiredJsonBody(metadata.partial()) },
  responses: changed,
});
const publish = createRoute({
  method: "post",
  path: "/api/agents/definitions/{slug}/publish",
  tags,
  summary: "Publish definition draft",
  request: { params, body: requiredJsonBody(z.strictObject({ releaseNote: note })) },
  responses: changed,
});
const discard = createRoute({
  method: "delete",
  path: "/api/agents/definitions/{slug}/draft",
  tags,
  summary: "Discard definition draft",
  request: { params },
  responses: changed,
});
const history = createRoute({
  method: "get",
  path: "/api/agents/definitions/{slug}/versions",
  tags,
  summary: "List published versions",
  request: { params },
  responses: { 200: jsonResponse("History", z.array(versionInfo)), ...errors },
});
const detail = createRoute({
  method: "get",
  path: "/api/agents/definitions/{slug}/versions/{version}",
  tags,
  summary: "Get definition version",
  description: "Read an immutable version",
  request: { params: params.extend({ version: z.coerce.number().int().positive() }) },
  responses: { 200: jsonResponse("Version", version), ...errors },
});
const target = z.union([z.literal("draft"), z.coerce.number().int().positive()]);
const diff = createRoute({
  method: "get",
  path: "/api/agents/definitions/{slug}/diff",
  tags,
  summary: "Diff definition versions",
  description: "Compare versions or a draft",
  request: { params, query: z.object({ from: target, to: target }) },
  responses: {
    200: jsonResponse(
      "Changes",
      z.object({
        fields: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })),
        systemPrompt: z.array(
          z.object({ kind: z.enum(["added", "removed", "unchanged"]), line: z.string() }),
        ),
        before: labels,
        after: labels,
      }),
    ),
    ...errors,
  },
});
const source = z.strictObject({ versionNumber: z.int().positive() });
const rollback = createRoute({
  method: "post",
  path: "/api/agents/definitions/{slug}/rollback",
  tags,
  summary: "Rollback agent definition",
  description: "Publish a historical configuration as a new version",
  request: { params, body: requiredJsonBody(source.extend({ releaseNote: note })) },
  responses: {
    ...changed,
    409: jsonResponse(
      "Configuration drift",
      z.object({
        code: z.string(),
        message: z.string(),
        details: z
          .array(
            z.object({ field: z.string(), reason: z.string(), reference: z.string().optional() }),
          )
          .optional(),
      }),
    ),
  },
});
const load = createRoute({
  method: "post",
  path: "/api/agents/definitions/{slug}/draft/load",
  tags,
  summary: "Load version into draft",
  description: "Load a version into the working draft",
  request: { params, body: requiredJsonBody(source) },
  responses: changed,
});
export const definitionRouteContracts = [
  available,
  list,
  options,
  create,
  update,
  remove,
  changeMetadata,
  publish,
  discard,
  history,
  detail,
  diff,
  rollback,
  load,
];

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
      return c.json(await service.write(requireAuthzContext(c), slug, "create", input), 201);
    },
  );
  const write = runtime.protect({
    permission: PERMISSIONS.AGENT_DEFINITION_UPDATE,
    blockImpersonation: true,
    audit: { action: PERMISSIONS.AGENT_DEFINITION_UPDATE, omitRequestBody: true },
  });
  router.openapi({ ...history, middleware: read }, async (c) =>
    c.json(await service.history(requireAuthzContext(c), c.req.valid("param").slug), 200),
  );
  router.openapi({ ...detail, middleware: read }, async (c) => {
    const { slug, version } = c.req.valid("param");
    return c.json(await service.detail(requireAuthzContext(c), slug, version), 200);
  });
  router.openapi({ ...diff, middleware: read }, async (c) => {
    const { from, to } = c.req.valid("query");
    return c.json(
      await service.diff(requireAuthzContext(c), c.req.valid("param").slug, from, to),
      200,
    );
  });
  router.openapi({ ...update, middleware: write }, async (c) =>
    c.json(
      await service.write(
        requireAuthzContext(c),
        c.req.valid("param").slug,
        "update",
        c.req.valid("json"),
      ),
      200,
    ),
  );
  router.openapi({ ...changeMetadata, middleware: write }, async (c) =>
    c.json(
      await service.write(
        requireAuthzContext(c),
        c.req.valid("param").slug,
        "metadata",
        c.req.valid("json"),
      ),
      200,
    ),
  );
  router.openapi({ ...publish, middleware: write }, async (c) =>
    c.json(
      await service.write(
        requireAuthzContext(c),
        c.req.valid("param").slug,
        "publish",
        c.req.valid("json"),
      ),
      200,
    ),
  );
  router.openapi({ ...discard, middleware: write }, async (c) =>
    c.json(await service.write(requireAuthzContext(c), c.req.valid("param").slug, "discard"), 200),
  );
  router.openapi({ ...load, middleware: write }, async (c) =>
    c.json(
      await service.write(
        requireAuthzContext(c),
        c.req.valid("param").slug,
        "load",
        c.req.valid("json"),
      ),
      200,
    ),
  );
  router.openapi({ ...rollback, middleware: write }, async (c) => {
    try {
      return c.json(
        await service.write(
          requireAuthzContext(c),
          c.req.valid("param").slug,
          "rollback",
          c.req.valid("json"),
        ),
        200,
      );
    } catch (error) {
      if (!(error instanceof DriftError)) throw error;
      return c.json(
        {
          code: "CONFLICT",
          message: localizeError(getRequestPreferences(c).locale, "errors.agentDefinitionDrift"),
          details: error.issues.map((issue) => ({
            field: issue.field,
            reference: issue.reference,
            reason: localizeError(getRequestPreferences(c).locale, issue.reason, issue.params),
          })),
        },
        409,
      );
    }
  });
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
      await service.remove(requireAuthzContext(c), c.req.valid("param").slug);
      return c.json({ deleted: true as const }, 200);
    },
  );
  return router;
}
