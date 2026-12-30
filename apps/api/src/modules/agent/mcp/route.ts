import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS, sanitizeSentryUrl } from "@tenson/shared";
import { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { getRequestPreferences } from "../../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthContext, requireAuthzContext } from "../../../middlewares/auth";
import { permissionCatalogItemSchema } from "../../roles/schema";
import { createRoleService } from "../../roles/service";
import { agentSlug } from "../definitions/access";
import { callbackPath, createPersonalOAuth } from "./oauth";
import {
  authorization,
  mcpExportSchema,
  mcpStatusSchema,
  promptCatalog,
  resolvePromptBody,
  createMcpServerBodySchema,
  mcpServerItemSchema,
  mcpServerSlugParamSchema,
  testMcpServerResponseSchema,
  updateMcpServerBodySchema,
} from "./schema";
import { createMcpServerService } from "./service";
const tags = ["Agents"];

const listMcpServers = createRoute({
  method: "get",
  path: "/api/agents/mcp-servers",
  tags,
  summary: "List MCP servers",
  description: "List configured MCP tool sources within the actor's Permission scope",
  responses: {
    200: jsonResponse("Configured MCP tool sources", z.array(mcpServerItemSchema)),
    ...errorResponses(401, 403),
  },
});

const getMcpServer = createRoute({
  method: "get",
  path: "/api/agents/mcp-servers/{slug}",
  tags,
  summary: "Get MCP server",
  description: "Read an MCP tool source and its Agent Definition bindings",
  request: { params: mcpServerSlugParamSchema },
  responses: {
    200: jsonResponse("Configured MCP tool source", mcpServerItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const exportMcpServers = createRoute({
  method: "get",
  path: "/api/agents/mcp-servers/export",
  tags,
  summary: "Export MCP servers",
  description: "Export MCP tool source configuration without credentials",
  request: { query: mcpServerSlugParamSchema.partial() },
  responses: {
    200: jsonResponse("Redacted MCP manifest", mcpExportSchema),
    ...errorResponses(400, 401, 403),
  },
});

const mcpOptions = createRoute({
  method: "get",
  path: "/api/agents/mcp-servers/options",
  tags,
  summary: "List MCP options",
  description: "List Agent Definition and Permission choices for MCP editors",
  responses: {
    200: jsonResponse(
      "MCP options",
      z
        .object({
          permissions: z.array(permissionCatalogItemSchema),
        })
        .openapi("AgentMcpOptions"),
    ),
    ...errorResponses(401, 403),
  },
});

const changeStatus = createRoute({
  method: "patch",
  path: "/api/agents/mcp-servers/{slug}/status",
  tags,
  summary: "Update MCP server status",
  description: "Enable or disable an MCP tool source",
  request: {
    params: mcpServerSlugParamSchema,
    body: requiredJsonBody(z.strictObject({ status: mcpStatusSchema })),
  },
  responses: {
    200: jsonResponse("Updated MCP tool source", mcpServerItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const createMcpServer = createRoute({
  method: "post",
  path: "/api/agents/mcp-servers",
  tags,
  summary: "Create MCP server",
  description: "Create a remote MCP tool source",
  request: {
    body: requiredJsonBody(createMcpServerBodySchema),
  },
  responses: {
    201: jsonResponse("Created MCP tool source", mcpServerItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateMcpServer = createRoute({
  method: "put",
  path: "/api/agents/mcp-servers/{slug}",
  tags,
  summary: "Update MCP server",
  description: "Update an MCP tool source, credentials, and approved tool policy",
  request: {
    params: mcpServerSlugParamSchema,
    body: requiredJsonBody(updateMcpServerBodySchema),
  },
  responses: {
    200: jsonResponse("Updated MCP tool source", mcpServerItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteMcpServer = createRoute({
  method: "delete",
  path: "/api/agents/mcp-servers/{slug}",
  tags,
  summary: "Delete MCP server",
  request: {
    params: mcpServerSlugParamSchema,
  },
  responses: {
    200: jsonResponse("Deleted MCP tool source", z.object({ deleted: z.literal(true) })),
    ...errorResponses(401, 403, 404),
  },
});

const testMcpServer = createRoute({
  method: "post",
  path: "/api/agents/mcp-servers/{slug}/test",
  tags,
  summary: "Test MCP server",
  description: "Test connectivity to a remote MCP tool source and discover its tools",
  request: {
    params: mcpServerSlugParamSchema,
  },
  responses: {
    200: jsonResponse("MCP connectivity test and tool discovery", testMcpServerResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const listPrompts = createRoute({
  method: "get",
  path: "/api/agents/{agentId}/prompts",
  tags,
  summary: "List MCP prompts",
  description: "List approved MCP prompts and personal authorization requirements",
  request: { params: z.object({ agentId: agentSlug }) },
  responses: { 200: jsonResponse("MCP prompts", promptCatalog), ...errorResponses(401, 403, 404) },
});
const resolvePrompt = createRoute({
  method: "post",
  path: "/api/agents/{agentId}/prompts/resolve",
  tags,
  summary: "Resolve MCP prompt",
  description: "Render an approved MCP prompt for the draft",
  request: { params: z.object({ agentId: agentSlug }), body: requiredJsonBody(resolvePromptBody) },
  responses: {
    200: jsonResponse("Draft", z.object({ text: z.string() })),
    ...errorResponses(400, 401, 403, 404),
  },
});
const authorize = createRoute({
  method: "post",
  path: "/api/agents/mcp-servers/{slug}/oauth/authorize",
  tags,
  summary: "Start personal MCP authorization",
  request: { params: mcpServerSlugParamSchema },
  responses: {
    200: jsonResponse("Authorization URL", z.object({ authorizationUrl: z.string() })),
    ...errorResponses(400, 401, 403, 404),
  },
});
const callback = createRoute({
  method: "get",
  path: callbackPath,
  tags,
  summary: "Complete MCP authorization",
  description: "Complete personal MCP authorization",
  request: { query: z.object({ code: z.string().min(1), state: z.string().min(1) }) },
  responses: {
    302: { description: "Return to Account Center" },
    ...errorResponses(400, 401, 403, 404),
  },
});
const listAuthorizations = createRoute({
  method: "get",
  path: "/api/me/mcp-authorizations",
  tags,
  summary: "List personal MCP authorizations",
  responses: {
    200: jsonResponse("Personal MCP authorizations", z.array(authorization)),
    ...errorResponses(401, 403),
  },
});
const revoke = createRoute({
  method: "delete",
  path: "/api/me/mcp-authorizations/{slug}",
  tags,
  summary: "Revoke MCP authorization",
  description: "Revoke personal MCP authorization",
  request: { params: mcpServerSlugParamSchema },
  responses: {
    200: jsonResponse("Revoked", z.object({ deleted: z.literal(true) })),
    ...errorResponses(401, 403, 404),
  },
});
export const mcpServerRouteContracts = [
  authorize,
  callback,
  listAuthorizations,
  revoke,
  listPrompts,
  resolvePrompt,
  listMcpServers,
  exportMcpServers,
  mcpOptions,
  getMcpServer,
  changeStatus,
  createMcpServer,
  updateMcpServer,
  deleteMcpServer,
  testMcpServer,
] as const;

export function createMcpServerRoute(
  runtime: ApiRuntime,
  options: { readonly allowedHosts?: readonly string[] } = {},
) {
  const service = createMcpServerService({
    db: runtime.db,
    fieldCryptoKeyRing: runtime.fieldCryptoKeyRing,
    allowedHosts: options.allowedHosts,
  });

  const router = createOpenAPIApp();
  const personal = createPersonalOAuth(runtime, options.allowedHosts);
  const security = {
    cookieOnly: true,
    blockImpersonation: true,
    permission: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.AGENT_MCP_TEST],
    mode: "ANY" as const,
  };
  router.openapi(
    { ...authorize, middleware: runtime.protect({ ...security, rateTier: "sensitive" }) },
    async (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(
        await personal.authorize(
          requireAuthzContext(c),
          requireAuthContext(c).sessionId,
          c.req.valid("param").slug,
        ),
        200,
      );
    },
  );
  router.openapi(
    {
      ...callback,
      middleware: runtime.protect({
        ...security,
        audit: { action: "me:mcp:authorize", omitRequestBody: true },
      }),
    },
    async (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      await personal.finish(
        requireAuthzContext(c),
        requireAuthContext(c).sessionId,
        new URL(c.req.url).searchParams,
        c.req.raw.signal,
      );
      return c.redirect(new URL("/account?tab=mcp", runtime.appUrl).href, 302);
    },
  );
  router.openapi({ ...listAuthorizations, middleware: runtime.protect(security) }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await personal.list(requireAuthzContext(c)), 200);
  });
  router.openapi(
    { ...revoke, middleware: runtime.protect({ ...security, audit: "me:mcp:revoke" }) },
    async (c) =>
      c.json(await personal.revoke(requireAuthzContext(c), c.req.valid("param").slug), 200),
  );
  router.openapi(
    {
      ...exportMcpServers,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_LIST,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_LIST },
      }),
    },
    async (c) => {
      const servers = await service.list(requireAuthzContext(c), c.req.valid("query").slug);
      const manifest = mcpExportSchema.parse({ exportedAt: new Date().toISOString(), servers });
      // URL 查询参数也可能携带凭据，不能只依赖请求头的字段筛选。
      for (const server of manifest.servers) server.url = sanitizeSentryUrl(server.url);
      return c.json(manifest, 200);
    },
  );

  router.openapi(
    {
      ...mcpOptions,
      middleware: runtime.protect({
        permission: [PERMISSIONS.AGENT_MCP_CREATE, PERMISSIONS.AGENT_MCP_UPDATE],
        mode: "ANY",
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const permissions = await createRoleService(
        runtime.db,
        runtime.authzService,
      ).listPermissions();
      return c.json({ permissions }, 200);
    },
  );

  router.openapi(
    {
      ...changeStatus,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_UPDATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_UPDATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const { slug } = c.req.valid("param");
      return c.json(
        await service.changeStatus(requireAuthzContext(c), slug, c.req.valid("json").status),
        200,
      );
    },
  );

  router.openapi(
    {
      ...listMcpServers,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const items = await service.list(actor);
      return c.json(items, 200);
    },
  );

  router.openapi(
    {
      ...getMcpServer,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const [item] = await service.list(requireAuthzContext(c), c.req.valid("param").slug);
      if (!item) throw DomainError.notFound("errors.notFound");
      return c.json(item, 200);
    },
  );

  router.openapi(
    {
      ...createMcpServer,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_CREATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_CREATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const body = c.req.valid("json");
      const created = await service.create(actor, body);
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateMcpServer,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_UPDATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_UPDATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { slug } = c.req.valid("param");
      const body = c.req.valid("json");
      const updated = await service.update(actor, slug, body);
      return c.json(updated, 200);
    },
  );

  router.openapi(
    {
      ...deleteMcpServer,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_DELETE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_DELETE },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { slug } = c.req.valid("param");
      const result = await service.remove(actor, slug);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...testMcpServer,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_MCP_TEST,
        cookieOnly: true,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_MCP_TEST },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { slug } = c.req.valid("param");
      const result = await service.test(
        actor,
        slug,
        c.req.raw.signal,
        getRequestPreferences(c).locale,
      );
      return c.json(result, 200);
    },
  );

  const chat = { permission: PERMISSIONS.AGENT_CHAT, cookieOnly: true, blockImpersonation: true };
  router.openapi({ ...listPrompts, middleware: runtime.protect(chat) }, async (c) => {
    c.header("Cache-Control", "private, no-store");
    return c.json(
      await service.prompts(requireAuthzContext(c), c.req.valid("param").agentId, c.req.raw.signal),
      200,
    );
  });
  router.openapi(
    {
      ...resolvePrompt,
      middleware: runtime.protect({
        ...chat,
        audit: { action: "agent:mcp:prompt", omitRequestBody: true },
      }),
    },
    async (c) =>
      c.json(
        await service.resolvePrompt(
          requireAuthzContext(c),
          c.req.valid("param").agentId,
          c.req.valid("json"),
          c.req.raw.signal,
        ),
        200,
      ),
  );
  return router;
}
