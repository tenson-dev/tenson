import { Redis, type RedisOptions } from "ioredis";

export type RedisHealthResult =
  | { ok: true; latencyMs: number }
  | { ok: false; latencyMs: number; error: string };

export function createRedisClient(redisUrl: string, options?: RedisOptions): Redis {
  return new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    ...options,
  });
}

export async function checkRedisHealth(redis: Redis): Promise<RedisHealthResult> {
  const startedAt = performance.now();
  try {
    const response: string = await redis.ping();
    if (response !== "PONG") {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - startedAt),
        error: `Unexpected Redis PING response: ${response}`,
      };
    }
    return {
      ok: true,
      latencyMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - startedAt),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
