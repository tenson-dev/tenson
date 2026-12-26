import { expect, it } from "vitest";

import { createBullMQQueue, QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import { clearRedisNamespace, createRedisJsonCache } from "../../../src/lib/redis/client";
import { REDIS_CACHE_NAMESPACES, REDIS_KEY_PREFIXES } from "../../../src/lib/redis/namespaces";
import { withRedisCluster } from "../../support/redis-cluster";

it("runs cache scripts, batch invalidation and BullMQ writes in Redis Cluster slots", async () => {
  await withRedisCluster(async (redis) => {
    for (const namespace of Object.values(REDIS_CACHE_NAMESPACES)) {
      const cache = createRedisJsonCache({
        redis,
        ...namespace,
        defaultTtlSeconds: 60,
        isValid: (value): value is string => typeof value === "string",
        failOpenOnRead: false,
      });
      await cache.getOrLoad("a", async () => ({ value: "one" }));
      await cache.getOrLoad("b", async () => ({ value: "two" }));
      expect(await cache.get("a")).toBe("one");
      expect(await cache.invalidate("a", "b")).toBe(2);
    }

    for (const prefix of [REDIS_KEY_PREFIXES.rateLimit, REDIS_KEY_PREFIXES.idempotency]) {
      await redis.set(prefix + "a", 1);
      await redis.set(prefix + "b", 2);
      expect(await clearRedisNamespace(redis, { prefix })).toBe(2);
    }

    const queue = createBullMQQueue(redis, QUEUE_NAMES.SCHEDULED_JOBS);
    try {
      await queue.add("scheduled", {});
      expect(await queue.getWaitingCount()).toBe(1);
    } finally {
      await queue.close();
    }
  });
});
