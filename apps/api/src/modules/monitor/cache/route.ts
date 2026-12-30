import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../../lib/http/i18n";
import { errorResponses, createOpenAPIApp, jsonResponse } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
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

const getCacheOverviewRoute = createRoute({
  method: "get",
  path: "/api/monitor/cache/overview",
  tags: ["Monitor"],
  summary: "Get cache overview",
  description: "Read Redis runtime metrics (INFO/DBSIZE) and controlled cache namespace directory",
  responses: {
    200: jsonResponse("Redis runtime overview", cacheOverviewResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listCacheKeysRoute = createRoute({
  method: "get",
  path: "/api/monitor/cache/keys",
  tags: ["Monitor"],
  summary: "List cache keys",
  description: "Non-blocking cursor-paginated Redis SCAN within an allowlisted namespace",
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
  summary: "Get cache value",
  description:
    "Inspect a single allowlisted Redis key with mandatory redaction for sensitive values",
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
  summary: "Delete cache key",
  description: "Non-blocking UNLINK of a single allowlisted Redis cache key (audited)",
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
  summary: "Clear cache namespace",
  description: "Non-blocking SCAN + chunked UNLINK of all keys under an allowlisted namespace",
  request: { params: cacheNamespaceParamSchema },
  responses: {
    200: jsonResponse("Namespace cleared", clearCacheNamespaceResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

export const cacheMonitorRouteContracts = [
  getCacheOverviewRoute,
  listCacheKeysRoute,
  inspectCacheKeyRoute,
  deleteCacheKeyRoute,
  clearCacheNamespaceRoute,
];

export function createCacheMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createCacheMonitorService(runtime.redis, runtime.fieldCryptoKeyRing);

  router.openapi(
    {
      ...getCacheOverviewRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    },
    async (c) => {
      return c.json(await service.getOverview(getRequestPreferences(c).locale), 200);
    },
  );

  router.openapi(
    {
      ...listCacheKeysRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listKeys(query), 200);
    },
  );

  router.openapi(
    {
      ...inspectCacheKeyRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_CACHE_LIST }),
    },
    async (c) => {
      const { key } = c.req.valid("query");
      return c.json(await service.inspectKey(key), 200);
    },
  );

  router.openapi(
    {
      ...deleteCacheKeyRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_CACHE_DELETE,
        rateTier: "sensitive",
        audit: "monitor:cache:delete-key",
      }),
    },
    async (c) => {
      const { key } = c.req.valid("query");
      return c.json(await service.deleteKey(key), 200);
    },
  );

  router.openapi(
    {
      ...clearCacheNamespaceRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_CACHE_DELETE,
        rateTier: "sensitive",
        audit: "monitor:cache:clear-namespace",
      }),
    },
    async (c) => {
      const { namespace } = c.req.valid("param");
      return c.json(await service.clearNamespace(namespace), 200);
    },
  );

  return router;
}
