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
