import {
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
} from "@workspace/db";
import { isSensitiveKey, REDACTED_VALUE, redactSensitiveData } from "@workspace/shared";
import type { Redis } from "ioredis";

import { DomainError } from "../../../lib/errors";
import { deleteRedisKeysByPrefix } from "../../../lib/redis";
import type { AuditDiffRecorder } from "../../../middlewares/audit";
import type { CacheNamespaceId } from "./schema";

export interface CacheNamespaceSpec {
  readonly id: CacheNamespaceId;
  readonly label: string;
  readonly prefix: string;
  readonly description: string;
  readonly sensitive: boolean;
}

export const CACHE_NAMESPACES: readonly CacheNamespaceSpec[] = [
  {
    id: "authz",
    label: "权限快照",
    prefix: "authz:user:",
    description: "用户 RBAC 权限码与五级 Data Scope 快照缓存",
    sensitive: false,
  },
  {
    id: "dict",
    label: "数据字典",
    prefix: "dict:type:",
    description: "启用状态的字典项按字典编码缓存",
    sensitive: false,
  },
  {
    id: "config",
    label: "系统参数",
    prefix: "config:key:",
    description: "运行期全局系统参数缓存（敏感键自动脱敏）",
    sensitive: false,
  },
  {
    id: "rateLimit",
    label: "接口限流",
    prefix: "rl:",
    description: "API 分级限流固定窗口计数器",
    sensitive: false,
  },
  {
    id: "idempotency",
    label: "幂等防重",
    prefix: "idemp:",
    description: "写接口 Idempotency-Key 锁与响应快照（敏感字段自动脱敏）",
    sensitive: true,
  },
  {
    id: "auth",
    label: "认证会话",
    prefix: "ba:",
    description: "Better Auth 会话二级缓存与登录限流（敏感，键名与值均强制脱敏）",
    sensitive: true,
  },
] as const;

const NAMESPACE_BY_ID = new Map<CacheNamespaceId, CacheNamespaceSpec>(
  CACHE_NAMESPACES.map((spec) => [spec.id, spec]),
);

const OPAQUE_KEY_REF_PREFIX = "ref:";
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

/**
 * Masks raw Better Auth session token keys (`ba:<token>`) so browsing cache keys never exposes
 * another User's bearer session token while keeping structured prefixes readable.
 */
export function formatDisplayCacheKey(rawKey: string, namespace: CacheNamespaceSpec): string {
  if (namespace.id !== "auth") {
    return rawKey;
  }
  const suffix = rawKey.slice(namespace.prefix.length);
  if (suffix.startsWith("active-sessions-") || suffix.startsWith("rate-limit")) {
    return rawKey;
  }
  if (suffix.length <= 8) {
    return `${namespace.prefix}****`;
  }
  return `${namespace.prefix}${suffix.slice(0, 4)}****${suffix.slice(-4)}`;
}

function resolveNamespaceForRawKey(rawKey: string): CacheNamespaceSpec | null {
  for (const spec of CACHE_NAMESPACES) {
    if (rawKey.startsWith(spec.prefix) && rawKey.length > spec.prefix.length) {
      return spec;
    }
  }
  return null;
}

function redactPreviewValue(
  rawValue: string,
  rawKey: string,
  namespace: CacheNamespaceSpec,
): { preview: string; redacted: boolean } {
  const tryParseJson = (): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(rawValue) };
    } catch {
      return { ok: false };
    }
  };

  if (namespace.id === "auth") {
    const parsed = tryParseJson();
    if (!parsed.ok) {
      return { preview: REDACTED_VALUE, redacted: true };
    }
    const val = parsed.value;
    if (
      val === null ||
      typeof val !== "object" ||
      (Array.isArray(val) && val.some((entry) => typeof entry !== "object" || entry === null))
    ) {
      return { preview: REDACTED_VALUE, redacted: true };
    }
    return {
      preview: JSON.stringify(redactSensitiveData(val), null, 2),
      redacted: true,
    };
  }

  if (namespace.id === "idempotency") {
    const parsed = tryParseJson();
    if (!parsed.ok) {
      return { preview: REDACTED_VALUE, redacted: true };
    }
    const candidate = parsed.value;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      const copy = { ...(candidate as Record<string, unknown>) };
      if (typeof copy.body === "string") {
        try {
          copy.body = redactSensitiveData(JSON.parse(copy.body));
        } catch {
          copy.body = REDACTED_VALUE;
        }
      }
      return {
        preview: JSON.stringify(redactSensitiveData(copy), null, 2),
        redacted: true,
      };
    }
    return {
      preview: JSON.stringify(redactSensitiveData(candidate), null, 2),
      redacted: true,
    };
  }

  if (namespace.id === "config") {
    const configKeyName = rawKey.slice(namespace.prefix.length);
    const keyIsSensitive = isSensitiveKey(configKeyName);
    const parsed = tryParseJson();
    if (parsed.ok) {
      if (
        keyIsSensitive &&
        (parsed.value === null || typeof parsed.value !== "object" || Array.isArray(parsed.value))
      ) {
        return { preview: REDACTED_VALUE, redacted: true };
      }
      const redactedObj = redactSensitiveData(parsed.value);
      if (
        keyIsSensitive &&
        redactedObj &&
        typeof redactedObj === "object" &&
        !Array.isArray(redactedObj)
      ) {
        (redactedObj as Record<string, unknown>).configValue = REDACTED_VALUE;
      }
      const rendered = JSON.stringify(redactedObj, null, 2);
      return {
        preview: rendered,
        redacted: keyIsSensitive || rendered.includes(REDACTED_VALUE),
      };
    }
    return keyIsSensitive
      ? { preview: REDACTED_VALUE, redacted: true }
      : { preview: rawValue, redacted: false };
  }

  const parsed = tryParseJson();
  if (parsed.ok) {
    const rendered = JSON.stringify(redactSensitiveData(parsed.value), null, 2);
    return { preview: rendered, redacted: rendered.includes(REDACTED_VALUE) };
  }
  return { preview: rawValue, redacted: false };
}

function truncatePreview(text: string): { preview: string; truncated: boolean } {
  if (text.length <= MAX_PREVIEW_CHARS) {
    return { preview: text, truncated: false };
  }
  return {
    preview: `${text.slice(0, MAX_PREVIEW_CHARS)}\n... (已截断，共 ${text.length} 字符)`,
    truncated: true,
  };
}

export function createCacheMonitorService(redis: Redis, fieldCryptoKeyRing: FieldCryptoKeyRing) {
  function encodeKeyHandle(rawKey: string, namespace: CacheNamespaceSpec): string {
    if (namespace.id === "auth") {
      return `${OPAQUE_KEY_REF_PREFIX}${encryptField(rawKey, fieldCryptoKeyRing)}`;
    }
    return rawKey;
  }

  function decodeAndAuthorizeKey(inputKey: string): {
    rawKey: string;
    displayKey: string;
    namespace: CacheNamespaceSpec;
  } {
    let rawKey = inputKey;
    if (inputKey.startsWith(OPAQUE_KEY_REF_PREFIX)) {
      try {
        rawKey = decryptField(inputKey.slice(OPAQUE_KEY_REF_PREFIX.length), fieldCryptoKeyRing);
      } catch (error) {
        if (error instanceof FieldCryptoError) {
          throw DomainError.badRequest("无效的缓存键句柄");
        }
        throw error;
      }
    }

    const namespace = resolveNamespaceForRawKey(rawKey);
    if (!namespace) {
      throw DomainError.forbidden("目标缓存键不在受控命名空间白名单内");
    }
    if (namespace.id === "auth" && !inputKey.startsWith(OPAQUE_KEY_REF_PREFIX)) {
      throw DomainError.forbidden("认证会话缓存键仅允许通过系统签发句柄访问");
    }

    return {
      rawKey,
      displayKey: formatDisplayCacheKey(rawKey, namespace),
      namespace,
    };
  }

  async function readRawRedisValue(rawKey: string, type: string): Promise<string> {
    switch (type) {
      case "string":
        return (await redis.get(rawKey)) ?? "";
      case "hash":
        return JSON.stringify(await redis.hgetall(rawKey));
      case "list":
        return JSON.stringify(await redis.lrange(rawKey, 0, 99));
      case "set":
        return JSON.stringify(await redis.smembers(rawKey));
      case "zset":
        return JSON.stringify(await redis.zrange(rawKey, 0, 99, "WITHSCORES"));
      default:
        return `[unsupported redis type: ${type}]`;
    }
  }

  return {
    async getOverview() {
      const [infoRaw, totalKeys] = await Promise.all([redis.info(), redis.dbsize()]);
      const info = parseRedisInfoMap(infoRaw);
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
        namespaces: CACHE_NAMESPACES.map((spec) => ({
          id: spec.id,
          label: spec.label,
          prefix: spec.prefix,
          description: spec.description,
          sensitive: spec.sensitive,
        })),
      };
    },

    async listKeys(input: {
      namespace: CacheNamespaceId;
      cursor: string;
      pageSize: number;
      keyword?: string;
    }) {
      const spec = NAMESPACE_BY_ID.get(input.namespace);
      if (!spec) {
        throw DomainError.badRequest("未知的缓存命名空间");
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
          const displayKey = formatDisplayCacheKey(rawKey, spec);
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
          displayKey: formatDisplayCacheKey(rawKey, spec),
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
        throw DomainError.notFound("缓存键不存在或已过期");
      }

      const rawValue = await readRawRedisValue(rawKey, type);
      const sizeBytes = Buffer.byteLength(rawValue, "utf8");
      const redactedResult = redactPreviewValue(rawValue, rawKey, namespace);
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

    async deleteKey(inputKey: string, onAuditDiff?: AuditDiffRecorder) {
      const { rawKey, displayKey, namespace } = decodeAndAuthorizeKey(inputKey);
      const unlinked = await redis.unlink(rawKey);

      onAuditDiff?.({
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

    async clearNamespace(namespaceId: CacheNamespaceId, onAuditDiff?: AuditDiffRecorder) {
      const spec = NAMESPACE_BY_ID.get(namespaceId);
      if (!spec) {
        throw DomainError.badRequest("未知的缓存命名空间");
      }

      const clearedKeys = await deleteRedisKeysByPrefix(redis, spec.prefix);
      onAuditDiff?.({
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
