import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import { requireAuthContext } from "../../middlewares/auth";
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

export function createConfigsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createConfigService(runtime.db, runtime.redis);

  const getConfigByKeyRoute = createRoute({
    method: "get",
    path: "/api/configs/by-key/{key}",
    tags: ["Configs"],
    summary: "Read a System Config value by key (Redis-cached)",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_CONFIG_LIST }),
    request: { params: configKeyParamSchema },
    responses: {
      200: {
        description: "System Config value",
        content: { "application/json": { schema: systemConfigValueResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const refreshConfigCacheRoute = createRoute({
    method: "post",
    path: "/api/configs/refresh-cache",
    tags: ["Configs"],
    summary: "Clear all cached System Config entries from Redis",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_CONFIG_UPDATE,
      audit: "system:config:refresh-cache",
    }),
    responses: {
      200: {
        description: "Cleared Redis System Config cache keys",
        content: { "application/json": { schema: refreshConfigCacheResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const listConfigsRoute = createRoute({
    method: "get",
    path: "/api/configs",
    tags: ["Configs"],
    summary: "List System Configs with pagination and filtering",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_CONFIG_LIST }),
    request: { query: listConfigsQuerySchema },
    responses: {
      200: {
        description: "Paginated System Configs",
        content: { "application/json": { schema: listConfigsResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const createConfigRoute = createRoute({
    method: "post",
    path: "/api/configs",
    tags: ["Configs"],
    summary: "Create a System Config",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_CONFIG_CREATE,
      audit: "system:config:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createConfigBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created System Config",
        content: { "application/json": { schema: systemConfigItemSchema } },
      },
      ...errorResponses(400, 401, 403, 409),
    },
  });

  const updateConfigRoute = createRoute({
    method: "patch",
    path: "/api/configs/{id}",
    tags: ["Configs"],
    summary: "Update a System Config and invalidate its Redis cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_CONFIG_UPDATE,
      audit: { action: "system:config:update", failClosedRequestFields: ["configValue"] },
    }),
    request: {
      params: configIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateConfigBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated System Config",
        content: { "application/json": { schema: systemConfigItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const deleteConfigRoute = createRoute({
    method: "delete",
    path: "/api/configs/{id}",
    tags: ["Configs"],
    summary: "Delete a non-built-in System Config and invalidate its Redis cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_CONFIG_DELETE,
      audit: "system:config:delete",
    }),
    request: { params: configIdParamSchema },
    responses: {
      200: {
        description: "Deleted System Config",
        content: { "application/json": { schema: deleteConfigResponseSchema } },
      },
      ...errorResponses(401, 403, 404, 409),
    },
  });

  router.openapi(getConfigByKeyRoute, async (c) => {
    const { key } = c.req.valid("param");
    return c.json(await service.getByKey(key), 200);
  });

  router.openapi(refreshConfigCacheRoute, async (c) => {
    return c.json(await service.refreshCache(), 200);
  });

  router.openapi(listConfigsRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(
      await service.list({
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        isBuiltin: query.isBuiltin === undefined ? undefined : query.isBuiltin === "true",
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      }),
      200,
    );
  });

  router.openapi(createConfigRoute, async (c) => {
    const body = c.req.valid("json");
    const actorUserId = requireAuthContext(c).userId;
    return c.json(await service.create(body, actorUserId, (diff) => setAuditDiff(c, diff)), 201);
  });

  router.openapi(updateConfigRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actorUserId = requireAuthContext(c).userId;
    return c.json(
      await service.update(id, body, actorUserId, (diff) => setAuditDiff(c, diff)),
      200,
    );
  });

  router.openapi(deleteConfigRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.remove(id, (diff) => setAuditDiff(c, diff)), 200);
  });

  return router;
}
