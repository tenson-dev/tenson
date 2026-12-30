import { createRoute } from "@hono/zod-openapi";
import { checkDatabaseHealth, type DbPool } from "@tenson/db";
import { ERROR_CODES, measureHealthCheck } from "@tenson/shared";
import type { MiddlewareHandler } from "hono";
import { RateLimiterMemory, type RateLimiterRes } from "rate-limiter-flexible";

import { jsonHttpError } from "../../lib/errors";
import {
  type AppBindings,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
} from "../../lib/http/openapi";
import type { RedisHealthResult } from "../../lib/redis/client";
import type { ObjectStorageClient } from "../storage";
import { healthResponseSchema, livenessResponseSchema } from "./schema";

export interface HealthRouteDeps {
  pool: DbPool;
  checkRedis: () => Promise<RedisHealthResult>;
  objectStorage: ObjectStorageClient;
  isDraining: () => boolean;
}

const liveRoute = createRoute({
  method: "get",
  path: "/livez",
  tags: ["System"],
  summary: "Check liveness",
  description: "Check whether the API process responds",
  responses: {
    200: jsonResponse("Process is alive", livenessResponseSchema),
    ...errorResponses(429),
  },
});

const readyRoute = createRoute({
  method: "get",
  path: "/readyz",
  tags: ["System"],
  summary: "Check readiness",
  description: "Check API readiness and dependency availability",
  responses: {
    200: jsonResponse("Service and dependencies are ready", healthResponseSchema),
    503: jsonResponse("Service is draining or a dependency is unavailable", healthResponseSchema),
    ...errorResponses(429),
  },
});

export const healthRouteContracts = [liveRoute, readyRoute];

const PROBE_TIMEOUT_MS = 1_500;
const skippedCheck = { ok: false, latencyMs: 0 };

function boundedProbe(check: () => Promise<{ ok: boolean; latencyMs: number }>) {
  let pending: ReturnType<typeof check> | undefined;
  return () => {
    if (pending) return pending;

    // Share one deadline and result until the underlying I/O settles.
    const deadline = Promise.withResolvers<{ ok: boolean; latencyMs: number }>();
    const timer = setTimeout(
      () => deadline.resolve({ ok: false, latencyMs: PROBE_TIMEOUT_MS }),
      PROBE_TIMEOUT_MS,
    );
    const measured = check()
      .then(({ ok, latencyMs }) => ({ ok, latencyMs }))
      .finally(() => {
        clearTimeout(timer);
        pending = undefined;
      });
    pending = Promise.race([measured, deadline.promise]);
    return pending;
  };
}

export function createHealthRoute(deps: HealthRouteDeps) {
  const router = createOpenAPIApp();
  const limiter = new RateLimiterMemory({ points: 60, duration: 10 });
  const database = boundedProbe(() => checkDatabaseHealth(deps.pool, PROBE_TIMEOUT_MS));
  const redis = boundedProbe(deps.checkRedis);
  const objectStorage = boundedProbe(() =>
    measureHealthCheck(() => deps.objectStorage.checkBucket(AbortSignal.timeout(PROBE_TIMEOUT_MS))),
  );

  const limitProbe: MiddlewareHandler<AppBindings> = async (c, next) => {
    c.header("Cache-Control", "no-store");
    try {
      // Redis availability must never affect the liveness limiter.
      await limiter.consume(`${c.req.path}:${c.get("clientIp") ?? "unknown"}`);
    } catch (error) {
      const { msBeforeNext } = error as RateLimiterRes;
      c.header("Retry-After", String(Math.ceil(msBeforeNext / 1000)));
      return jsonHttpError(c, 429, ERROR_CODES.RATE_LIMITED, "errors.rateLimited");
    }
    return next();
  };

  router.openapi({ ...liveRoute, middleware: [limitProbe] }, (c) =>
    c.json({ status: "ok" as const }, 200),
  );

  router.openapi({ ...readyRoute, middleware: [limitProbe] }, async (c) => {
    const [db, cache, storage] = deps.isDraining()
      ? [skippedCheck, skippedCheck, skippedCheck]
      : await Promise.all([database(), redis(), objectStorage()]);
    const status: "draining" | "ok" | "degraded" = deps.isDraining()
      ? "draining"
      : db.ok && cache.ok && storage.ok
        ? "ok"
        : "degraded";

    return c.json(
      {
        status,
        timestamp: new Date().toISOString(),
        checks: { database: db, redis: cache, objectStorage: storage },
      },
      status === "ok" ? 200 : 503,
    );
  });

  return router;
}
