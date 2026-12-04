import { createRoute } from "@hono/zod-openapi";
import { checkDatabaseHealth } from "@workspace/db";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { createOpenAPIApp } from "../../lib/openapi";
import { checkRedisHealth } from "../../lib/redis";
import { healthResponseSchema } from "./schema";

export interface HealthRouteDeps {
  pool: Pool;
  redis: Redis;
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
      description: "One or more dependencies are degraded",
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
