import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  apiErrorResponseSchema,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { jsonSettingsResult } from "./response";
import {
  listSettingsResponseSchema,
  patchSettingsBodySchema,
  publicSettingsResponseSchema,
  resetSettingsBodySchema,
  settingGroupSchema,
  settingsGroupParamSchema,
} from "./schema";
import { createSettingsService } from "./service";

const getPublicSettingsRoute = createRoute({
  method: "get",
  path: "/api/public/settings",
  tags: ["System Settings"],
  summary: "Get public settings",
  responses: {
    200: jsonResponse("Public System Settings", publicSettingsResponseSchema),
    ...errorResponses(429, 503),
  },
});

const listSettingsRoute = createRoute({
  method: "get",
  path: "/api/settings",
  tags: ["System Settings"],
  summary: "List settings",
  description: "Read System Settings and their override status by group",
  responses: {
    200: jsonResponse("Grouped System Settings", listSettingsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const patchSettingsRoute = createRoute({
  method: "patch",
  path: "/api/settings/{group}",
  tags: ["System Settings"],
  summary: "Update setting group",
  description: "Atomically save a partial System Setting group",
  request: {
    params: settingsGroupParamSchema,
    body: requiredJsonBody(patchSettingsBodySchema),
  },
  responses: {
    200: jsonResponse("Updated System Setting group", settingGroupSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const resetSettingsRoute = createRoute({
  method: "post",
  path: "/api/settings/{group}/reset",
  tags: ["System Settings"],
  summary: "Reset setting group",
  description: "Restore selected System Settings or an entire group to their defaults",
  request: {
    params: settingsGroupParamSchema,
    body: { content: { "application/json": { schema: resetSettingsBodySchema } } },
  },
  responses: {
    200: jsonResponse("Restored System Setting group", settingGroupSchema),
    ...errorResponses(400, 401, 403, 404),
    415: jsonResponse("Unsupported media type", apiErrorResponseSchema),
  },
});

export const settingsRouteContracts = [
  getPublicSettingsRoute,
  listSettingsRoute,
  patchSettingsRoute,
  resetSettingsRoute,
];

export function createSettingsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createSettingsService(runtime.db, runtime.configValues);

  router.openapi({ ...getPublicSettingsRoute, middleware: [runtime.publicRateLimit] }, async (c) =>
    c.json(await runtime.settings.getPublic(), 200),
  );
  router.openapi(
    {
      ...listSettingsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_SETTING_READ }),
    },
    async (c) => c.json(await service.list(), 200),
  );
  router.openapi(
    {
      ...patchSettingsRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_SETTING_UPDATE,
        audit: { action: "system:setting:update", failClosedRequestFields: "all" },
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
        permission: PERMISSIONS.SYSTEM_SETTING_UPDATE,
        audit: { action: "system:setting:reset", failClosedRequestFields: "all" },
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
