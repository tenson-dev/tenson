import { type HealthCheckResult, measureHealthCheck } from "@workspace/shared";
import { Redis, type RedisOptions } from "ioredis";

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

const REDIS_UNLINK_BATCH_SIZE = 500;

/**
 * Deletes all Redis keys matching `${prefix}*` incrementally via `SCAN` + chunked `UNLINK`
 * so manual cache refreshes never block Redis with `KEYS *` or accept wildcard prefixes.
 */
export async function deleteRedisKeysByPrefix(redis: Redis, prefix: string): Promise<number> {
  if (!prefix || /[*?[\]]/.test(prefix)) {
    throw new Error("Redis key prefix must be a non-empty literal prefix without glob characters");
  }

  let cursor = "0";
  let deleted = 0;

  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
    cursor = nextCursor;
    for (let offset = 0; offset < keys.length; offset += REDIS_UNLINK_BATCH_SIZE) {
      const batch = keys.slice(offset, offset + REDIS_UNLINK_BATCH_SIZE);
      if (batch.length > 0) {
        deleted += await redis.unlink(...batch);
      }
    }
  } while (cursor !== "0");

  return deleted;
}
