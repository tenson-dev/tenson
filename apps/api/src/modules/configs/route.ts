import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  configIdParamSchema,
  configKeyParamSchema,
  createConfigBodySchema,
  deleteConfigResponseSchema,
  listConfigsQuerySchema,
  listConfigsResponseSchema,
  refreshConfigCacheResponseSchema,
  systemConfigItemSchema,
  systemConfigValueResponseSchema,
  updateConfigBodySchema,
} from "./schema";
import { createConfigService } from "./service";

const getConfigByKeyRoute = createRoute({
  method: "get",
  path: "/api/configs/by-key/{key}",
  tags: ["Configs"],
  summary: "Get config by key",
  description: "Read a System Config value by key (Redis-cached)",
  request: { params: configKeyParamSchema },
  responses: {
    200: jsonResponse("System Config value", systemConfigValueResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const refreshConfigCacheRoute = createRoute({
  method: "post",
  path: "/api/configs/refresh-cache",
  tags: ["Configs"],
  summary: "Refresh config cache",
  description: "Clear all cached System Config entries from Redis",
  responses: {
    200: jsonResponse("Cleared Redis System Config cache keys", refreshConfigCacheResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listConfigsRoute = createRoute({
  method: "get",
  path: "/api/configs",
  tags: ["Configs"],
  summary: "List configs",
  description: "List System Configs with pagination and filtering",
  request: { query: listConfigsQuerySchema },
  responses: {
    200: jsonResponse("Paginated System Configs", listConfigsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const createConfigRoute = createRoute({
  method: "post",
  path: "/api/configs",
  tags: ["Configs"],
  summary: "Create config",
  request: {
    body: requiredJsonBody(createConfigBodySchema),
  },
  responses: {
    201: jsonResponse("Created System Config", systemConfigItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateConfigRoute = createRoute({
  method: "patch",
  path: "/api/configs/{id}",
  tags: ["Configs"],
  summary: "Update config",
  description: "Update a System Config and invalidate its Redis cache",
  request: {
    params: configIdParamSchema,
    body: requiredJsonBody(updateConfigBodySchema),
  },
  responses: {
    200: jsonResponse("Updated System Config", systemConfigItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteConfigRoute = createRoute({
  method: "delete",
  path: "/api/configs/{id}",
  tags: ["Configs"],
  summary: "Delete config",
  description: "Delete a non-built-in System Config and invalidate its Redis cache",
  request: { params: configIdParamSchema },
  responses: {
    200: jsonResponse("Deleted System Config", deleteConfigResponseSchema),
    ...errorResponses(401, 403, 404, 409),
  },
});

export const configsRouteContracts = [
  getConfigByKeyRoute,
  refreshConfigCacheRoute,
  listConfigsRoute,
  createConfigRoute,
  updateConfigRoute,
  deleteConfigRoute,
];

export function createConfigsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createConfigService(runtime.db, runtime.configValues);

  router.openapi(
    {
      ...getConfigByKeyRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_CONFIG_LIST }),
    },
    async (c) => {
      const { key } = c.req.valid("param");
      return c.json(await service.getByKey(key), 200);
    },
  );

  router.openapi(
    {
      ...refreshConfigCacheRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_CONFIG_UPDATE,
        audit: { action: "system:config:refresh-cache", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      return c.json(await service.refreshCache(), 200);
    },
  );

  router.openapi(
    {
      ...listConfigsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_CONFIG_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await service.list({
          ...query,
          isBuiltin: query.isBuiltin === undefined ? undefined : query.isBuiltin === "true",
          includeManaged:
            query.includeManaged === undefined ? undefined : query.includeManaged === "true",
        }),
        200,
      );
    },
  );

  router.openapi(
    {
      ...createConfigRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_CONFIG_CREATE,
        audit: { action: "system:config:create", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actorUserId = requireAuthzContext(c).userId;
      return c.json(await service.create(body, actorUserId), 201);
    },
  );

  router.openapi(
    {
      ...updateConfigRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_CONFIG_UPDATE,
        audit: { action: "system:config:update", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const actorUserId = requireAuthzContext(c).userId;
      return c.json(await service.update(id, body, actorUserId), 200);
    },
  );

  router.openapi(
    {
      ...deleteConfigRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_CONFIG_DELETE,
        audit: { action: "system:config:delete", failClosedRequestFields: "all" },
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(await service.remove(id), 200);
    },
  );

  return router;
}
