import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";
import { agentSettingsRegistry } from "@tenson/shared/settings";

import {
  apiErrorResponseSchema,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthzContext } from "../../../middlewares/auth";
import { jsonSettingsResult } from "../../settings/response";
import {
  listSettingsResponseSchema,
  patchSettingsBodySchema,
  resetSettingsBodySchema,
  settingGroupSchema,
  settingsGroupParamSchema,
} from "../../settings/schema";
import { createSettingsService } from "../../settings/service";

const listSettingsRoute = createRoute({
  method: "get",
  path: "/api/agents/settings",
  tags: ["Agents"],
  summary: "Read Agent Settings and their override status by group",
  responses: {
    200: jsonResponse("Grouped Agent Settings", listSettingsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const patchSettingsRoute = createRoute({
  method: "patch",
  path: "/api/agents/settings/{group}",
  tags: ["Agents"],
  summary: "Atomically save a partial Agent Setting group",
  request: {
    params: settingsGroupParamSchema,
    body: requiredJsonBody(patchSettingsBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Agent Setting group", settingGroupSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const resetSettingsRoute = createRoute({
  method: "post",
  path: "/api/agents/settings/{group}/reset",
  tags: ["Agents"],
  summary: "Restore selected Agent Settings or an entire group to their defaults",
  request: {
    params: settingsGroupParamSchema,
    body: { content: { "application/json": { schema: resetSettingsBodySchema } } },
  },
  responses: {
    200: jsonResponse("Restored Agent Setting group", settingGroupSchema),
    ...errorResponses(400, 401, 403, 404),
    415: jsonResponse("Unsupported media type", apiErrorResponseSchema),
  },
});

export const agentSettingsRouteContracts = [
  listSettingsRoute,
  patchSettingsRoute,
  resetSettingsRoute,
];

export function createAgentSettingsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createSettingsService(runtime.db, runtime.configValues, agentSettingsRegistry);

  router.openapi(
    {
      ...listSettingsRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_READ,
      }),
    },
    async (c) => c.json(await service.list(), 200),
  );
  router.openapi(
    {
      ...patchSettingsRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_UPDATE,
        audit: { action: "agent:setting:update", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      const { group } = c.req.valid("param");
      const patch = c.req.valid("json");
      const result = await service.update(group, patch, requireAuthzContext(c).userId);
      return jsonSettingsResult(c, result, patch);
    },
  );
  router.openapi(
    {
      ...resetSettingsRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_UPDATE,
        audit: { action: "agent:setting:reset", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      const { group } = c.req.valid("param");
      const body = c.req.valid("json");
      const result = await service.reset(group, body.keys);
      return jsonSettingsResult(c, result, body);
    },
  );
  return router;
}
