import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { getRequestPreferences } from "../../../lib/i18n";
import { createOpenAPIApp, jsonResponse } from "../../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../../lib/runtime";
import {
  cacheKeyQuerySchema,
  cacheKeyValueResponseSchema,
  cacheNamespaceParamSchema,
  cacheOverviewResponseSchema,
  clearCacheNamespaceResponseSchema,
  deleteCacheKeyResponseSchema,
  listCacheKeysQuerySchema,
  listCacheKeysResponseSchema,
} from "./schema";
import { createCacheMonitorService } from "./service";

export function createCacheMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createCacheMonitorService(runtime.redis, runtime.fieldCryptoKeyRing);

  const getCacheOverviewRoute = createRoute({
    method: "get",
    path: "/api/monitor/cache/overview",
    tags: ["Monitor"],
    summary: "Read Redis runtime metrics (INFO/DBSIZE) and controlled cache namespace directory",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    responses: {
      200: jsonResponse("Redis runtime overview", cacheOverviewResponseSchema),
      ...errorResponses(401, 403),
    },
  });

  const listCacheKeysRoute = createRoute({
    method: "get",
    path: "/api/monitor/cache/keys",
    tags: ["Monitor"],
    summary: "Non-blocking cursor-paginated Redis SCAN within an allowlisted namespace",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    request: { query: listCacheKeysQuerySchema },
    responses: {
      200: jsonResponse("Scanned cache keys with type and TTL", listCacheKeysResponseSchema),
      ...errorResponses(400, 401, 403),
    },
  });

  const inspectCacheKeyRoute = createRoute({
    method: "get",
    path: "/api/monitor/cache/value",
    tags: ["Monitor"],
    summary: "Inspect a single allowlisted Redis key with mandatory redaction for sensitive values",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    request: { query: cacheKeyQuerySchema },
    responses: {
      200: jsonResponse("Redacted cache key preview", cacheKeyValueResponseSchema),
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const deleteCacheKeyRoute = createRoute({
    method: "delete",
    path: "/api/monitor/cache/key",
    tags: ["Monitor"],
    summary: "Non-blocking UNLINK of a single allowlisted Redis cache key (audited)",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_CACHE_DELETE,
      rateTier: "sensitive",
      audit: "monitor:cache:delete-key",
    }),
    request: { query: cacheKeyQuerySchema },
    responses: {
      200: jsonResponse("Cache key unlinked", deleteCacheKeyResponseSchema),
      ...errorResponses(400, 401, 403),
    },
  });

  const clearCacheNamespaceRoute = createRoute({
    method: "delete",
    path: "/api/monitor/cache/namespace/{namespace}",
    tags: ["Monitor"],
    summary: "Non-blocking SCAN + chunked UNLINK of all keys under an allowlisted namespace",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_CACHE_DELETE,
      rateTier: "sensitive",
      audit: "monitor:cache:clear-namespace",
    }),
    request: { params: cacheNamespaceParamSchema },
    responses: {
      200: jsonResponse("Namespace cleared", clearCacheNamespaceResponseSchema),
      ...errorResponses(400, 401, 403),
    },
  });

  router.openapi(getCacheOverviewRoute, async (c) => {
    return c.json(await service.getOverview(getRequestPreferences(c).locale), 200);
  });

  router.openapi(listCacheKeysRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listKeys(query), 200);
  });

  router.openapi(inspectCacheKeyRoute, async (c) => {
    const { key } = c.req.valid("query");
    return c.json(await service.inspectKey(key), 200);
  });

  router.openapi(deleteCacheKeyRoute, async (c) => {
    const { key } = c.req.valid("query");
    return c.json(await service.deleteKey(key), 200);
  });

  router.openapi(clearCacheNamespaceRoute, async (c) => {
    const { namespace } = c.req.valid("param");
    return c.json(await service.clearNamespace(namespace), 200);
  });

  return router;
}
