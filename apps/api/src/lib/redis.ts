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

/**
 * Deletes all Redis keys matching `${prefix}*` incrementally via `SCAN` + batched `DEL`
 * so manual cache refreshes never block Redis with `KEYS *`.
 */
export async function deleteRedisKeysByPrefix(redis: Redis, prefix: string): Promise<number> {
  let cursor = "0";
  let deleted = 0;

  do {
    const [nextCursor, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
    cursor = nextCursor;
    if (keys.length > 0) {
      deleted += await redis.del(...keys);
    }
  } while (cursor !== "0");

  return deleted;
}
