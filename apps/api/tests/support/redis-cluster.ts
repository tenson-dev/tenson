import { RedisContainer } from "@testcontainers/redis";
import type { Redis } from "ioredis";
import { vi } from "vitest";

import { createRedisClient } from "../../src/lib/redis/client";

export async function withRedisCluster(run: (redis: Redis) => Promise<void>) {
  // One primary enforces CROSSSLOT for Lua and multi-key commands without requiring a routing proxy.
  const container = await new RedisContainer("redis:7-alpine")
    .withCommand(["redis-server", "--cluster-enabled", "yes"])
    .start();
  const redis = createRedisClient(container.getConnectionUrl());
  try {
    await redis.cluster("ADDSLOTSRANGE", 0, 16383);
    await vi.waitUntil(async () => (await redis.cluster("INFO")).includes("cluster_state:ok"), {
      timeout: 10_000,
    });
    await run(redis);
  } finally {
    redis.disconnect();
    await container.stop();
  }
}
