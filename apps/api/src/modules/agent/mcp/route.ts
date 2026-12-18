import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";
import { z } from "zod";

import { getRequestPreferences } from "../../../lib/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthzContext } from "../../../middlewares/auth";
import {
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
  summary: "List configured MCP tool sources within the actor's Permission scope",
  responses: {
    200: jsonResponse("Configured MCP tool sources", z.array(mcpServerItemSchema)),
    ...errorResponses(401, 403),
  },
});

const createMcpServer = createRoute({
  method: "post",
  path: "/api/agents/mcp-servers",
  tags,
  summary: "Create a disabled remote MCP tool source",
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
  summary: "Update an MCP tool source, credentials, and approved tool policy",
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
  summary: "Delete an MCP tool source",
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
  summary: "Test connectivity to a remote MCP tool source and discover its tools",
  request: {
    params: mcpServerSlugParamSchema,
  },
  responses: {
    200: jsonResponse("MCP connectivity test and tool discovery", testMcpServerResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

export const mcpServerRouteContracts = [
  listMcpServers,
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
    audit: runtime.agentAudit?.record,
  });

  const router = createOpenAPIApp();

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

  return router;
}
