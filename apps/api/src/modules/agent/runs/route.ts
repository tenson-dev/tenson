import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../../lib/i18n";
import { createOpenAPIApp, errorResponses, jsonResponse } from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthzContext } from "../../../middlewares/auth";
import {
  agentRunDetailSchema,
  agentRunIdParamSchema,
  listAgentRunsQuerySchema,
  listAgentRunsResponseSchema,
} from "./schema";
import { createAgentRunsService } from "./service";

const tags = ["Agents"];

const listAgentRunsRoute = createRoute({
  method: "get",
  path: "/api/agent/runs",
  tags,
  summary: "Paginated Agent Run operational search scoped by RBAC Data Scope",
  request: { query: listAgentRunsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Agent Runs", listAgentRunsResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getAgentRunDetailRoute = createRoute({
  method: "get",
  path: "/api/agent/runs/{runId}",
  tags,
  summary: "Get operational metadata and ordered HITL interrupts for one Agent Run",
  request: {
    params: agentRunIdParamSchema,
    query: listAgentRunsQuerySchema.pick({ automationId: true }),
  },
  responses: {
    200: jsonResponse("Agent Run detail", agentRunDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

export const agentRunsRouteContracts = [listAgentRunsRoute, getAgentRunDetailRoute];

export function createAgentRunsRoute(
  runtime: ApiRuntime,
  options: { readonly phoenixUrl?: string | (() => string | undefined) } = {},
) {
  const router = createOpenAPIApp();
  const service = createAgentRunsService(runtime.db, { phoenixUrl: options.phoenixUrl });

  router.openapi(
    {
      ...listAgentRunsRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_RUN_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const actor = requireAuthzContext(c);
      const { timezone } = getRequestPreferences(c);
      return c.json(await service.listRuns(query, actor, timezone), 200);
    },
  );

  router.openapi(
    {
      ...getAgentRunDetailRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_RUN_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const { runId } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      return c.json(await service.getRunById(runId, actor, c.req.valid("query").automationId), 200);
    },
  );

  return router;
}
