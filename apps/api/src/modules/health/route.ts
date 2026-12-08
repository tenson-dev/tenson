import { createRoute } from "@hono/zod-openapi";
import { checkDatabaseHealth, type DbPool } from "@workspace/db";
import type { Redis } from "ioredis";

import { createOpenAPIApp } from "../../lib/openapi";
import { checkRedisHealth } from "../../lib/redis";
import { healthResponseSchema } from "./schema";

export interface HealthRouteDeps {
  pool: DbPool;
  redis: Redis;
  isDraining?: () => boolean;
}

const getHealthRoute = createRoute({
  method: "get",
  path: "/api/health",
  tags: ["System"],
  summary: "Check API, PostgreSQL, and Redis health",
  responses: {
    200: {
      description: "Service and dependencies are healthy",
      content: {
        "application/json": {
          schema: healthResponseSchema,
        },
      },
    },
    503: {
      description: "Service is draining or one or more dependencies are degraded",
      content: {
        "application/json": {
          schema: healthResponseSchema,
        },
      },
    },
  },
});

export function createHealthRoute(deps: HealthRouteDeps) {
  const router = createOpenAPIApp();

  router.openapi(getHealthRoute, async (c) => {
    if (deps.isDraining?.()) {
      return c.json(
        {
          status: "draining" as const,
          timestamp: new Date().toISOString(),
          checks: {
            database: { ok: false, latencyMs: 0, error: "draining" },
            redis: { ok: false, latencyMs: 0, error: "draining" },
          },
        },
        503,
      );
    }

    const [database, redis] = await Promise.all([
      checkDatabaseHealth(deps.pool),
      checkRedisHealth(deps.redis),
    ]);

    const healthy = database.ok && redis.ok;
    const payload = {
      status: healthy ? ("ok" as const) : ("degraded" as const),
      timestamp: new Date().toISOString(),
      checks: {
        database,
        redis,
      },
    };

    return c.json(payload, healthy ? 200 : 503);
  });

  return router;
}
