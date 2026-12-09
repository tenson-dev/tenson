import { type HealthCheckResult, measureHealthCheck } from "@workspace/shared";
import { Redis, type RedisOptions } from "ioredis";

import { logger } from "./observability";

export type RedisHealthResult = HealthCheckResult;

export function createRedisClient(redisUrl: string, options?: RedisOptions): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    ...options,
  });
}

export function checkRedisHealth(redis: Redis): Promise<RedisHealthResult> {
  return measureHealthCheck(async () => {
    const response: string = await redis.ping();
    if (response !== "PONG") {
      throw new Error(`Unexpected Redis PING response: ${response}`);
    }
  });
}

const REDIS_BATCH_SIZE = 500;
const GLOB_CHAR_PATTERN = /[*?[\]]/;

function assertLiteralPrefix(prefix: string): void {
  if (!prefix || GLOB_CHAR_PATTERN.test(prefix)) {
    throw new Error("Redis key prefix must be a non-empty literal prefix without glob characters");
  }
}

/**
 * Deletes all Redis keys matching `${prefix}*` incrementally via `SCAN` + chunked `UNLINK`
 * so manual cache refreshes never block Redis with `KEYS *` or accept wildcard prefixes.
 */
export async function deleteRedisKeysByPrefix(redis: Redis, prefix: string): Promise<number> {
  assertLiteralPrefix(prefix);

  let deleted = 0;

  if (typeof redis.scanStream === "function") {
    const stream = redis.scanStream({ match: `${prefix}*`, count: 200 });
    for await (const keys of stream as AsyncIterable<string[]>) {
      for (let offset = 0; offset < keys.length; offset += REDIS_BATCH_SIZE) {
        const batch = keys.slice(offset, offset + REDIS_BATCH_SIZE);
        if (batch.length > 0) {
          deleted += await redis.unlink(...batch);
        }
      }
    }
    return deleted;
  }

  let cursor = "0";
  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
    cursor = nextCursor;
    for (let offset = 0; offset < keys.length; offset += REDIS_BATCH_SIZE) {
      const batch = keys.slice(offset, offset + REDIS_BATCH_SIZE);
      if (batch.length > 0) {
        deleted += await redis.unlink(...batch);
      }
    }
  } while (cursor !== "0");

  return deleted;
}

export interface RedisJsonCacheLoadResult<T> {
  value: T;
  /** Optional per-entry TTL override in seconds (defaults to `defaultTtlSeconds`). */
  ttlSeconds?: number;
  /** Set `false` to bypass writing back to Redis (e.g. avoid negative-caching unknown keys). */
  cache?: boolean;
}

export interface CreateRedisJsonCacheOptions<T> {
  redis: Redis;
  /** Literal non-empty Redis key prefix without glob characters, e.g. `"dict:type:"`. */
  prefix: string;
  /** Default TTL in seconds for cached entries. */
  defaultTtlSeconds: number;
  /** Structural type guard executed after `JSON.parse`; invalid entries self-heal on next load. */
  isValid: (value: unknown, normalizedId: string) => value is T;
  /** Optional key ID normalizer (e.g. trim/lowercase). */
  normalizeId?: (id: string) => string;
  /** When true (default), transient Redis read/populate failures degrade gracefully to DB loader. */
  failOpenOnRead?: boolean;
  /** Optional label for structured error logs. */
  label?: string;
}

export interface RedisJsonCache<T> {
  key: (id: string) => string;
  get: (id: string) => Promise<T | null>;
  set: (id: string, value: T, ttlSeconds?: number) => Promise<void>;
  getOrLoad: (
    id: string,
    loader: (normalizedId: string) => Promise<RedisJsonCacheLoadResult<T>>,
  ) => Promise<T>;
  invalidate: (...ids: string[]) => Promise<number>;
  flushPrefix: () => Promise<number>;
}

/**
 * Namespaced JSON cache-aside helper over Redis with structural validation, corrupt-entry
 * self-healing, configurable fail-open read degradation, chunked `DEL`, and glob-safe `SCAN`+`UNLINK`.
 */
export function createRedisJsonCache<T>(
  options: CreateRedisJsonCacheOptions<T>,
): RedisJsonCache<T> {
  assertLiteralPrefix(options.prefix);
  if (!Number.isInteger(options.defaultTtlSeconds) || options.defaultTtlSeconds <= 0) {
    throw new Error("Redis cache defaultTtlSeconds must be a positive integer");
  }
  const {
    redis,
    prefix,
    defaultTtlSeconds,
    isValid,
    normalizeId = (id: string) => id,
    failOpenOnRead = true,
    label = prefix,
  } = options;

  function keyFromNormalized(normalizedId: string): string {
    return `${prefix}${normalizedId}`;
  }

  function key(id: string): string {
    return keyFromNormalized(normalizeId(id));
  }

  async function getByNormalizedId(normalizedId: string): Promise<T | null> {
    const cacheKey = keyFromNormalized(normalizedId);
    let raw: string | null;
    try {
      raw = await redis.get(cacheKey);
    } catch (error) {
      if (!failOpenOnRead) throw error;
      logger.error(
        {
          scope: `redis-cache:${label}`,
          key: cacheKey,
          err: error,
        },
        `[redis-cache:${label}] Failed to read key; degrading to loader`,
      );
      return null;
    }

    if (raw === null) return null;

    try {
      const parsed: unknown = JSON.parse(raw);
      return isValid(parsed, normalizedId) ? parsed : null;
    } catch {
      return null;
    }
  }

  async function setByNormalizedId(
    normalizedId: string,
    value: T,
    ttlSeconds = defaultTtlSeconds,
  ): Promise<void> {
    const cacheKey = keyFromNormalized(normalizedId);
    const safeTtl = Math.max(1, Math.floor(ttlSeconds));
    await redis.set(cacheKey, JSON.stringify(value), "EX", safeTtl);
  }

  async function get(id: string): Promise<T | null> {
    return getByNormalizedId(normalizeId(id));
  }

  async function set(id: string, value: T, ttlSeconds = defaultTtlSeconds): Promise<void> {
    await setByNormalizedId(normalizeId(id), value, ttlSeconds);
  }

  async function getOrLoad(
    id: string,
    loader: (normalizedId: string) => Promise<RedisJsonCacheLoadResult<T>>,
  ): Promise<T> {
    const normalizedId = normalizeId(id);
    const cached = await getByNormalizedId(normalizedId);
    if (cached !== null) {
      return cached;
    }

    const loaded = await loader(normalizedId);
    if (loaded.cache !== false) {
      const ttl = loaded.ttlSeconds ?? defaultTtlSeconds;
      try {
        await setByNormalizedId(normalizedId, loaded.value, ttl);
      } catch (error) {
        if (!failOpenOnRead) throw error;
        logger.error(
          {
            scope: `redis-cache:${label}`,
            key: keyFromNormalized(normalizedId),
            err: error,
          },
          `[redis-cache:${label}] Failed to populate key after DB load`,
        );
      }
    }
    return loaded.value;
  }

  async function invalidate(...ids: string[]): Promise<number> {
    const uniqueKeys = Array.from(
      new Set(
        ids
          .map((id) => normalizeId(id))
          .filter((id) => id.length > 0)
          .map((id) => `${prefix}${id}`),
      ),
    );
    if (uniqueKeys.length === 0) return 0;

    let deleted = 0;
    for (let offset = 0; offset < uniqueKeys.length; offset += REDIS_BATCH_SIZE) {
      const batch = uniqueKeys.slice(offset, offset + REDIS_BATCH_SIZE);
      deleted += await redis.del(...batch);
    }
    return deleted;
  }

  async function flushPrefix(): Promise<number> {
    return deleteRedisKeysByPrefix(redis, prefix);
  }

  return {
    key,
    get,
    set,
    getOrLoad,
    invalidate,
    flushPrefix,
  };
}
