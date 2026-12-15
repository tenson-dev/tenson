import {
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
} from "@workspace/db";
import type { Locale } from "@workspace/shared/i18n";
import type { Redis } from "ioredis";

import { truncateText } from "../../../lib/async-utils";
import { DomainError } from "../../../lib/errors";
import { createApiTranslator } from "../../../lib/i18n";
import { clearRedisNamespace } from "../../../lib/redis";
import { createRedisCacheGeneration } from "../../../lib/redis-cache-generation";
import {
  getRedisNamespace,
  REDIS_NAMESPACES,
  type RedisNamespaceSpec,
  resolveRedisNamespaceForRawKey,
} from "../../../lib/redis-namespaces";
import { recordAuditDiff } from "../../../middlewares/audit";
import type { CacheNamespaceId } from "./schema";

const OPAQUE_KEY_REF_PREFIX = "ref:";
// Stateless handles share a fixed purpose context, separate from every database field.
const CACHE_KEY_HANDLE_CONTEXT = { table: "redis", column: "key", recordId: "cache-monitor" };
const MAX_SCAN_ROUNDS = 12;
const MAX_PREVIEW_CHARS = 8_192;

function parseRedisInfoMap(infoRaw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of infoRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sep = line.indexOf(":");
    if (sep <= 0) continue;
    map.set(line.slice(0, sep), line.slice(sep + 1));
  }
  return map;
}

function parseIntMetric(map: Map<string, string>, key: string): number {
  const raw = map.get(key);
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function truncatePreview(text: string): { preview: string; truncated: boolean } {
  const result = truncateText(text, MAX_PREVIEW_CHARS);
  return { preview: result.text, truncated: result.truncated };
}

export function createCacheMonitorService(redis: Redis, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  function encodeKeyHandle(rawKey: string, namespace: RedisNamespaceSpec): string {
    if (namespace.requireOpaqueHandle) {
      return `${OPAQUE_KEY_REF_PREFIX}${encryptField(rawKey, fieldCryptoKeyRing, CACHE_KEY_HANDLE_CONTEXT)}`;
    }
    return rawKey;
  }

  function decodeAndAuthorizeKey(inputKey: string): {
    rawKey: string;
    displayKey: string;
    namespace: RedisNamespaceSpec;
  } {
    let rawKey = inputKey;
    if (inputKey.startsWith(OPAQUE_KEY_REF_PREFIX)) {
      try {
        rawKey = decryptField(
          inputKey.slice(OPAQUE_KEY_REF_PREFIX.length),
          fieldCryptoKeyRing,
          CACHE_KEY_HANDLE_CONTEXT,
        );
      } catch (error) {
        if (error instanceof FieldCryptoError) {
          throw DomainError.badRequest("errors.cacheHandleInvalid");
        }
        throw error;
      }
    }

    const namespace = resolveRedisNamespaceForRawKey(rawKey);
    if (!namespace) {
      throw DomainError.forbidden("errors.cacheKeyNotAllowed");
    }
    if (namespace.requireOpaqueHandle && !inputKey.startsWith(OPAQUE_KEY_REF_PREFIX)) {
      throw DomainError.forbidden("errors.cacheOpaqueHandleRequired");
    }

    return {
      rawKey,
      displayKey: namespace.formatDisplayKey(rawKey),
      namespace,
    };
  }

  async function readRawRedisValue(rawKey: string, type: string): Promise<string> {
    switch (type) {
      case "string":
        return (await redis.get(rawKey)) ?? "";
      case "hash": {
        const [, entries] = await redis.hscan(rawKey, "0", "COUNT", 100);
        const preview: Record<string, string> = {};
        for (let i = 0; i + 1 < entries.length; i += 2) {
          preview[entries[i]!] = entries[i + 1]!;
        }
        return JSON.stringify(preview);
      }
      case "list":
        return JSON.stringify(await redis.lrange(rawKey, 0, 99));
      case "set": {
        const [, members] = await redis.sscan(rawKey, "0", "COUNT", 100);
        return JSON.stringify(members);
      }
      case "zset":
        return JSON.stringify(await redis.zrange(rawKey, 0, 99, "WITHSCORES"));
      default:
        return `[unsupported redis type: ${type}]`;
    }
  }

  return {
    async getOverview(locale: Locale) {
      const t = createApiTranslator(locale);
      const [serverInfo, clientsInfo, memoryInfo, statsInfo, totalKeys] = await Promise.all([
        redis.info("server"),
        redis.info("clients"),
        redis.info("memory"),
        redis.info("stats"),
        redis.dbsize(),
      ]);
      const info = parseRedisInfoMap(`${serverInfo}\n${clientsInfo}\n${memoryInfo}\n${statsInfo}`);
      const hits = parseIntMetric(info, "keyspace_hits");
      const misses = parseIntMetric(info, "keyspace_misses");
      const totalLookups = hits + misses;

      return {
        redisVersion: info.get("redis_version") ?? "unknown",
        uptimeSeconds: parseIntMetric(info, "uptime_in_seconds"),
        connectedClients: parseIntMetric(info, "connected_clients"),
        usedMemoryBytes: parseIntMetric(info, "used_memory"),
        usedMemoryHuman: info.get("used_memory_human") ?? "0B",
        usedMemoryPeakBytes: parseIntMetric(info, "used_memory_peak"),
        usedMemoryPeakHuman: info.get("used_memory_peak_human") ?? "0B",
        totalKeys,
        keyspaceHits: hits,
        keyspaceMisses: misses,
        hitRatePercent: totalLookups > 0 ? Number(((hits / totalLookups) * 100).toFixed(2)) : null,
        instantaneousOpsPerSec: parseIntMetric(info, "instantaneous_ops_per_sec"),
        namespaces: REDIS_NAMESPACES.map((spec) => ({
          id: spec.id,
          label: t(`cacheNamespaces.${spec.id}.label`),
          prefix: spec.prefix,
          description: t(`cacheNamespaces.${spec.id}.description`),
          sensitive: spec.sensitive,
          readOnly: spec.readOnly,
        })),
      };
    },

    async listKeys(input: {
      namespace: CacheNamespaceId;
      cursor: string;
      pageSize: number;
      keyword?: string;
    }) {
      const spec = getRedisNamespace(input.namespace);
      if (!spec) {
        throw DomainError.badRequest("errors.cacheNamespaceUnknown");
      }

      const keywordLower = input.keyword?.trim().toLowerCase() ?? "";
      const collectedKeys: string[] = [];
      const seenKeys = new Set<string>();
      let cursor = input.cursor;
      let rounds = 0;

      // Strict non-blocking cursor SCAN (never KEYS *); bounded rounds per request.
      // Never truncate mid-batch so advancing to `nextCursor` never silently skips keys.
      do {
        const [nextCursor, batch] = await redis.scan(
          cursor,
          "MATCH",
          `${spec.prefix}*`,
          "COUNT",
          input.pageSize,
        );
        cursor = nextCursor;
        rounds += 1;

        for (const rawKey of batch) {
          if (seenKeys.has(rawKey)) continue;
          const displayKey = spec.formatDisplayKey(rawKey);
          if (keywordLower && !displayKey.toLowerCase().includes(keywordLower)) {
            continue;
          }
          seenKeys.add(rawKey);
          collectedKeys.push(rawKey);
        }
      } while (cursor !== "0" && collectedKeys.length < input.pageSize && rounds < MAX_SCAN_ROUNDS);

      if (collectedKeys.length === 0) {
        return {
          namespace: spec.id,
          prefix: spec.prefix,
          items: [],
          nextCursor: cursor,
          hasMore: cursor !== "0",
        };
      }

      const pipeline = redis.pipeline();
      for (const rawKey of collectedKeys) {
        pipeline.type(rawKey);
        pipeline.ttl(rawKey);
      }
      const metaResults = (await pipeline.exec()) ?? [];

      const items = collectedKeys.map((rawKey, idx) => {
        const typeEntry = metaResults[idx * 2];
        const ttlEntry = metaResults[idx * 2 + 1];
        const type = typeof typeEntry?.[1] === "string" ? typeEntry[1] : "unknown";
        const ttlSeconds = typeof ttlEntry?.[1] === "number" ? ttlEntry[1] : -2;
        return {
          key: encodeKeyHandle(rawKey, spec),
          displayKey: spec.formatDisplayKey(rawKey),
          namespace: spec.id,
          type,
          ttlSeconds,
        };
      });

      return {
        namespace: spec.id,
        prefix: spec.prefix,
        items,
        nextCursor: cursor,
        hasMore: cursor !== "0",
      };
    },

    async inspectKey(inputKey: string) {
      const { rawKey, displayKey, namespace } = decodeAndAuthorizeKey(inputKey);
      const [type, ttlSeconds] = await Promise.all([redis.type(rawKey), redis.ttl(rawKey)]);

      if (type === "none") {
        throw DomainError.notFound("errors.cacheKeyNotFound");
      }

      const rawValue = await readRawRedisValue(rawKey, type);
      const sizeBytes = Buffer.byteLength(rawValue, "utf8");
      const redactedResult = namespace.redactPreview(rawValue, rawKey);
      const finalPreview = truncatePreview(redactedResult.preview);

      return {
        key: encodeKeyHandle(rawKey, namespace),
        displayKey,
        namespace: namespace.id,
        type,
        ttlSeconds,
        sizeBytes,
        redacted: redactedResult.redacted,
        truncated: finalPreview.truncated,
        preview: finalPreview.preview,
      };
    },

    async deleteKey(inputKey: string) {
      const { rawKey, displayKey, namespace } = decodeAndAuthorizeKey(inputKey);
      if (namespace.readOnly) {
        throw DomainError.forbidden("errors.cacheNamespaceReadOnly", { namespace: namespace.id });
      }
      const unlinked = namespace.generationKey
        ? await createRedisCacheGeneration(redis, namespace.generationKey).invalidate([rawKey])
        : await redis.unlink(rawKey);

      recordAuditDiff({
        meta: {
          namespace: namespace.id,
          displayKey,
          deleted: unlinked > 0,
        },
      });

      return {
        deleted: unlinked > 0,
        displayKey,
        namespace: namespace.id,
      };
    },

    async clearNamespace(namespaceId: CacheNamespaceId) {
      const spec = getRedisNamespace(namespaceId);
      if (!spec) {
        throw DomainError.badRequest("errors.cacheNamespaceUnknown");
      }
      if (spec.readOnly) {
        throw DomainError.forbidden("errors.cacheNamespaceBulkReadOnly", { namespace: spec.id });
      }

      const clearedKeys = await clearRedisNamespace(redis, spec);
      recordAuditDiff({
        meta: {
          namespace: spec.id,
          prefix: spec.prefix,
          clearedKeys,
        },
      });

      return {
        namespace: spec.id,
        prefix: spec.prefix,
        clearedKeys,
      };
    },
  };
}

export type CacheMonitorService = ReturnType<typeof createCacheMonitorService>;
