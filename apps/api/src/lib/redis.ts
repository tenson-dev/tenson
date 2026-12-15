import { type HealthCheckResult, measureHealthCheck } from "@workspace/shared";
import { Redis, type RedisOptions } from "ioredis";

import { logger } from "./observability";
import { createRedisCacheGeneration, type RedisCacheGenerations } from "./redis-cache-generation";
import type { RedisNamespaceSpec } from "./redis-namespaces";

export type RedisHealthResult = HealthCheckResult;
export const REDIS_MONITOR_TIMEOUT_MS = 1_500;

export function createRedisClient(redisUrl: string, options?: RedisOptions): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    ...options,
  });
}

export function createRedisMonitorClient(redis: Redis) {
  // Close an unresponsive socket so expired probe commands leave the queue without disrupting business traffic.
  const client = redis.duplicate({
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    connectTimeout: REDIS_MONITOR_TIMEOUT_MS,
    socketTimeout: REDIS_MONITOR_TIMEOUT_MS,
    commandTimeout: REDIS_MONITOR_TIMEOUT_MS,
  });
  client.on("error", (err) =>
    logger.warn({ err, scope: "redis:monitor" }, "Redis monitoring connection failed"),
  );
  return client;
}

export function checkRedisHealth(client: Redis): Promise<RedisHealthResult> {
  return measureHealthCheck(async () => {
    if (client.status === "wait") await client.connect();
    if ((await client.ping()) !== "PONG") throw new Error("Unexpected Redis PING response");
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
export async function clearRedisNamespace(
  redis: Redis,
  { prefix, generationKey }: Pick<RedisNamespaceSpec, "prefix" | "generationKey">,
): Promise<number> {
  assertLiteralPrefix(prefix);
  // Readers must stop accepting old values before SCAN starts, including on an empty namespace.
  if (generationKey) await createRedisCacheGeneration(redis, generationKey).advanceFlush();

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
  /** Literal non-empty Redis key prefix without glob characters, e.g. `"{dict}:type:"`. */
  prefix: string;
  /** Default TTL in seconds for cached entries. */
  defaultTtlSeconds: number;
  /** Structural type guard executed after `JSON.parse`; invalid entries self-heal on next load. */
  isValid: (value: unknown, normalizedId: string) => value is T;
  /** Optional key ID normalizer (e.g. trim/lowercase). */
  normalizeId?: (id: string) => string;
  /** When true (default), transient Redis read/populate failures degrade gracefully to DB loader. */
  failOpenOnRead?: boolean;
  /** Shared coordination key kept outside the data prefix so bulk cache flushes cannot delete it. */
  generationKey?: string;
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
 * self-healing, optional generation checks, batched invalidation, and glob-safe `SCAN` + `UNLINK`.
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
    generationKey,
    label = prefix,
  } = options;

  const guard = generationKey ? createRedisCacheGeneration(redis, generationKey) : null;

  function keyFromNormalized(normalizedId: string): string {
    return `${prefix}${normalizedId}`;
  }

  function key(id: string): string {
    return keyFromNormalized(normalizeId(id));
  }

  async function read(normalizedId: string): Promise<{
    value: T | null;
    generations?: RedisCacheGenerations;
  }> {
    const cacheKey = keyFromNormalized(normalizedId);
    let raw: string | null;
    let generations: RedisCacheGenerations | undefined;
    try {
      if (guard) {
        const [stored, write, flush] = await guard.read(cacheKey);
        raw = stored;
        generations = [write, flush];
      } else {
        raw = await redis.get(cacheKey);
      }
    } catch (error) {
      if (!failOpenOnRead) throw error;
      logger.error(
        { scope: `redis-cache:${label}`, key: cacheKey, err: error },
        `[redis-cache:${label}] Failed to read key; degrading to loader`,
      );
      return { value: null };
    }

    let data: unknown;
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!generations) {
          data = parsed;
        } else if (
          parsed &&
          typeof parsed === "object" &&
          "generation" in parsed &&
          parsed.generation === generations[1] &&
          "value" in parsed
        ) {
          data = parsed.value;
        }
      } catch {
        // Invalid cache entries are treated like misses, but still use the observed generations.
      }
    }
    return { value: isValid(data, normalizedId) ? data : null, generations };
  }

  async function write(
    normalizedId: string,
    value: T,
    ttlSeconds = defaultTtlSeconds,
    generations?: RedisCacheGenerations,
  ): Promise<void> {
    const cacheKey = keyFromNormalized(normalizedId);
    const ttl = Math.max(1, Math.floor(ttlSeconds));
    if (guard) {
      // A loader without a generation snapshot must never write behind a committed mutation.
      if (generations) await guard.fill(cacheKey, generations, value, ttl);
    } else {
      await redis.set(cacheKey, JSON.stringify(value), "EX", ttl);
    }
  }

  async function get(id: string): Promise<T | null> {
    return (await read(normalizeId(id))).value;
  }

  async function set(id: string, value: T, ttlSeconds = defaultTtlSeconds): Promise<void> {
    const normalizedId = normalizeId(id);
    const snapshot = guard ? await read(normalizedId) : undefined;
    await write(normalizedId, value, ttlSeconds, snapshot?.generations);
  }

  async function getOrLoad(
    id: string,
    loader: (normalizedId: string) => Promise<RedisJsonCacheLoadResult<T>>,
  ): Promise<T> {
    const normalizedId = normalizeId(id);
    const snapshot = await read(normalizedId);
    if (snapshot.value !== null) return snapshot.value;

    const loaded = await loader(normalizedId);
    if (loaded.cache !== false) {
      try {
        await write(normalizedId, loaded.value, loaded.ttlSeconds, snapshot.generations);
      } catch (error) {
        if (!failOpenOnRead) throw error;
        logger.error(
          { scope: `redis-cache:${label}`, key: keyFromNormalized(normalizedId), err: error },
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
      deleted += guard ? await guard.invalidate(batch) : await redis.del(...batch);
    }
    return deleted;
  }

  return {
    key,
    get,
    set,
    getOrLoad,
    invalidate,
    flushPrefix: () => clearRedisNamespace(redis, options),
  };
}
