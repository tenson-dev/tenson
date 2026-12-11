import { createRoute } from "@hono/zod-openapi";
import { ERROR_CODES, PERMISSIONS } from "@workspace/shared";

import { jsonLocalizedError } from "../../lib/errors";
import {
  createOpenAPIApp,
  errorResponses,
  formatValidationIssues,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthContext } from "../../middlewares/auth";
import {
  listSettingsResponseSchema,
  patchSettingsBodySchema,
  publicSettingsResponseSchema,
  settingGroupSchema,
  settingsGroupParamSchema,
} from "./schema";
import { createSettingsService } from "./service";

const getPublicSettingsRoute = createRoute({
  method: "get",
  path: "/api/public/settings",
  tags: ["System Settings"],
  summary: "Read the public System Settings",
  responses: {
    200: jsonResponse("Public System Settings", publicSettingsResponseSchema),
    ...errorResponses(429, 503),
  },
});

const listSettingsRoute = createRoute({
  method: "get",
  path: "/api/settings",
  tags: ["System Settings"],
  summary: "Read System Settings and their override status by group",
  responses: {
    200: jsonResponse("Grouped System Settings", listSettingsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const patchSettingsRoute = createRoute({
  method: "patch",
  path: "/api/settings/{group}",
  tags: ["System Settings"],
  summary: "Atomically save a partial System Setting group",
  request: {
    params: settingsGroupParamSchema,
    body: requiredJsonBody(patchSettingsBodySchema),
  },
  responses: {
    200: jsonResponse("Updated System Setting group", settingGroupSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const settingsRouteContracts = [
  getPublicSettingsRoute,
  listSettingsRoute,
  patchSettingsRoute,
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
      const result = await service.update(group, patch, requireAuthContext(c).userId);
      if (!result.valid) {
        return jsonLocalizedError(c, 400, (locale) => ({
          code: ERROR_CODES.VALIDATION_ERROR,
          ...formatValidationIssues(result.issues, locale, patch),
          messageKey: "errors.invalidInput",
          requestId: c.get("requestId"),
        }));
      }
      return c.json(result.group, 200);
    },
  );
  return router;
}
