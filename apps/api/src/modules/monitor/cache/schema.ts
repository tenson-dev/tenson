import { z } from "@hono/zod-openapi";

import { REDIS_NAMESPACE_IDS, type RedisNamespaceId } from "../../../lib/redis-namespaces";

export const CACHE_NAMESPACE_IDS = REDIS_NAMESPACE_IDS;

export type CacheNamespaceId = RedisNamespaceId;

export const cacheNamespaceIdSchema = z.enum(CACHE_NAMESPACE_IDS);

export const cacheNamespaceDescriptorSchema = z
  .object({
    id: cacheNamespaceIdSchema,
    label: z.string(),
    prefix: z.string(),
    description: z.string(),
    sensitive: z.boolean(),
    readOnly: z.boolean(),
  })
  .openapi("CacheNamespaceDescriptor");

export const cacheOverviewResponseSchema = z
  .object({
    redisVersion: z.string(),
    uptimeSeconds: z.number().int().nonnegative(),
    connectedClients: z.number().int().nonnegative(),
    usedMemoryBytes: z.number().int().nonnegative(),
    usedMemoryHuman: z.string(),
    usedMemoryPeakBytes: z.number().int().nonnegative(),
    usedMemoryPeakHuman: z.string(),
    totalKeys: z.number().int().nonnegative(),
    keyspaceHits: z.number().int().nonnegative(),
    keyspaceMisses: z.number().int().nonnegative(),
    hitRatePercent: z.number().nullable(),
    instantaneousOpsPerSec: z.number().int().nonnegative(),
    namespaces: z.array(cacheNamespaceDescriptorSchema),
  })
  .openapi("CacheOverviewResponse");

export const listCacheKeysQuerySchema = z.object({
  namespace: cacheNamespaceIdSchema,
  cursor: z.string().trim().regex(/^\d+$/, "Invalid Redis SCAN cursor").default("0"),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
  keyword: z.string().trim().max(100).optional(),
});

export const cacheKeyItemSchema = z
  .object({
    /** Key identifier for value lookup and deletion. Namespaces requiring opaque handles return `ref:...`. */
    key: z.string(),
    /** Key name formatted for safe display according to the namespace policy. */
    displayKey: z.string(),
    namespace: cacheNamespaceIdSchema,
    type: z.string(),
    /** TTL in seconds (`-1` = no expiry, `-2` = expired/missing). */
    ttlSeconds: z.number().int(),
  })
  .openapi("CacheKeyItem");

export const listCacheKeysResponseSchema = z
  .object({
    namespace: cacheNamespaceIdSchema,
    prefix: z.string(),
    items: z.array(cacheKeyItemSchema),
    nextCursor: z.string(),
    hasMore: z.boolean(),
  })
  .openapi("ListCacheKeysResponse");

export const cacheKeyQuerySchema = z.object({
  key: z.string().trim().min(1).max(1024),
});

export const cacheKeyValueResponseSchema = z
  .object({
    key: z.string(),
    displayKey: z.string(),
    namespace: cacheNamespaceIdSchema,
    type: z.string(),
    ttlSeconds: z.number().int(),
    sizeBytes: z.number().int().nonnegative(),
    redacted: z.boolean(),
    truncated: z.boolean(),
    preview: z.string(),
  })
  .openapi("CacheKeyValueResponse");

export const deleteCacheKeyResponseSchema = z
  .object({
    deleted: z.boolean(),
    displayKey: z.string(),
    namespace: cacheNamespaceIdSchema,
  })
  .openapi("DeleteCacheKeyResponse");

export const cacheNamespaceParamSchema = z.object({
  namespace: cacheNamespaceIdSchema,
});

export const clearCacheNamespaceResponseSchema = z
  .object({
    namespace: cacheNamespaceIdSchema,
    prefix: z.string(),
    clearedKeys: z.number().int().nonnegative(),
  })
  .openapi("ClearCacheNamespaceResponse");
