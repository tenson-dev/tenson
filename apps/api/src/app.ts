import { randomUUID } from "node:crypto";

import { Scalar } from "@scalar/hono-api-reference";
import {
  type AuthInstance,
  DEFAULT_TRUSTED_PROXIES,
  extractClientIp,
} from "@workspace/auth/server";
import { createDb, type Database, type DbPool, type FieldCryptoKeyRing } from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import { secureHeaders } from "hono/secure-headers";
import type { Redis } from "ioredis";

import { resolveFieldCryptoKeyRing } from "./env";
import { resolveHttpError } from "./lib/errors";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import { createApiRuntime } from "./lib/runtime";
import { type ApiRateLimitConfig, createRateLimitFactory } from "./middlewares/rate-limit";
import { createAuthConfigRoute, type PublicCaptchaConfig } from "./modules/auth-config/route";
import { createAuthzRoute } from "./modules/authz/route";
import { type AuthzService, createAuthzService } from "./modules/authz/service";
import { createConfigsRoute } from "./modules/configs/route";
import { createDepartmentsRoute } from "./modules/departments/route";
import { createDictionariesRoute } from "./modules/dictionaries/route";
import type { RealtimeEventHub } from "./modules/events/hub";
import { createEventsRoute } from "./modules/events/route";
import { createHealthRoute } from "./modules/health/route";
import { createJobsModule, type JobsModule } from "./modules/jobs";
import { createQueueBoardRoute, QUEUE_BOARD_BASE_PATH } from "./modules/jobs/board";
import { createJobsRoute } from "./modules/jobs/route";
import { createLogsRoute } from "./modules/logs/route";
import { createMeRoute } from "./modules/me/route";
import { createCacheMonitorRoute } from "./modules/monitor/cache/route";
import { createOnlineMonitorRoute } from "./modules/monitor/online/route";
import { createServerMonitorRoute } from "./modules/monitor/server/route";
import { createNoticesRoute } from "./modules/notices/route";
import { createRolesRoute } from "./modules/roles/route";
import { createSessionsRoute } from "./modules/sessions/route";
import { createUsersRoute } from "./modules/users/route";

export interface AppDeps {
  pool: DbPool;
  db?: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService?: AuthzService;
  captchaPublicConfig?: PublicCaptchaConfig;
  trustedProxies?: string[];
  fieldCryptoKeyRing?: FieldCryptoKeyRing;
  eventHub?: RealtimeEventHub;
  sseHeartbeatMs?: number;
  rateLimit?: ApiRateLimitConfig;
  jobsModule?: JobsModule;
}

export function createApp(deps: AppDeps) {
  const app = createOpenAPIApp();
  const db = deps.db ?? createDb(deps.pool);
  const authzService = deps.authzService ?? createAuthzService(db, deps.redis);
  const fieldCryptoKeyRing = resolveFieldCryptoKeyRing(deps.fieldCryptoKeyRing);
  const trustedProxies = deps.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const jobsModule = deps.jobsModule ?? createJobsModule({ db, redis: deps.redis });
  const runtime = createApiRuntime({
    db,
    redis: deps.redis,
    auth: deps.auth,
    authzService,
    fieldCryptoKeyRing,
    eventHub: deps.eventHub,
    rateLimit: deps.rateLimit,
  });
  const publicRateLimit = createRateLimitFactory({
    redis: deps.redis,
    config: deps.rateLimit,
  })("general");

  const apiSecureHeaders = secureHeaders({
    xContentTypeOptions: "nosniff",
    xFrameOptions: "DENY",
    referrerPolicy: "strict-origin-when-cross-origin",
    xXssProtection: "0",
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      objectSrc: ["'none'"],
    },
  });

  const scalarSecureHeaders = secureHeaders({
    xContentTypeOptions: "nosniff",
    xFrameOptions: "DENY",
    referrerPolicy: "strict-origin-when-cross-origin",
    xXssProtection: "0",
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
      imgSrc: ["'self'", "data:", "https:"],
      fontSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  });

  const bullBoardSecureHeaders = secureHeaders({
    xContentTypeOptions: "nosniff",
    xFrameOptions: "DENY",
    referrerPolicy: "strict-origin-when-cross-origin",
    xXssProtection: "0",
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
    },
  });

  app.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? randomUUID();
    c.set("requestId", requestId);
    c.set("clientIp", extractClientIp(c.req.raw.headers, trustedProxies));
    c.header("X-Request-Id", requestId);
    await next();
  });

  app.use("*", async (c, next) => {
    if (c.req.path === "/reference" || c.req.path.startsWith("/reference/")) {
      return scalarSecureHeaders(c, next);
    }
    if (
      c.req.path === QUEUE_BOARD_BASE_PATH ||
      c.req.path.startsWith(`${QUEUE_BOARD_BASE_PATH}/`)
    ) {
      return bullBoardSecureHeaders(c, next);
    }
    return apiSecureHeaders(c, next);
  });

  app.use("/api/auth-config", publicRateLimit);

  // Block external direct calls to Better Auth admin endpoints before rate-limit or handler (ADR-0003).
  app.use("/api/auth/*", async (c, next) => {
    const normalizedPath = c.req.path.replace(/\/{2,}/g, "/").toLowerCase();
    if (normalizedPath === "/api/auth/admin" || normalizedPath.startsWith("/api/auth/admin/")) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "Direct access to Better Auth admin endpoints is forbidden",
          requestId: c.get("requestId"),
        },
        403,
      );
    }
    await next();
    return undefined;
  });

  // Mount Better Auth handler for sign-in, sign-out, session, etc.
  app.on(["POST", "GET"], "/api/auth/*", (c) => deps.auth.handler(c.req.raw));

  app.route("/", createHealthRoute(deps));
  app.route("/", createAuthConfigRoute(deps.captchaPublicConfig));
  app.route("/", createMeRoute(runtime));
  app.route("/", createAuthzRoute(runtime));
  app.route("/", createDepartmentsRoute(runtime));
  app.route("/", createDictionariesRoute(runtime));
  app.route("/", createConfigsRoute(runtime));
  app.route("/", createNoticesRoute(runtime));
  app.route("/", createRolesRoute(runtime));
  app.route("/", createUsersRoute(runtime));
  app.route("/", createSessionsRoute(runtime));
  app.route("/", createLogsRoute(runtime));
  app.route("/", createOnlineMonitorRoute(runtime));
  app.route("/", createCacheMonitorRoute(runtime));
  app.route("/", createServerMonitorRoute(runtime));
  app.route("/", createJobsRoute(runtime, jobsModule.service));
  app.route("/", createQueueBoardRoute(runtime, jobsModule));
  app.route("/", createEventsRoute(runtime, { heartbeatMs: deps.sseHeartbeatMs }));

  app.doc31("/doc", OPENAPI_DOCUMENT_CONFIG);
  app.get(
    "/reference",
    Scalar({
      url: "/doc",
      pageTitle: "TanStack Admin API Reference",
    }),
  );

  app.notFound((c) =>
    c.json(
      {
        code: ERROR_CODES.NOT_FOUND,
        message: "Route not found",
        requestId: c.get("requestId"),
      },
      404,
    ),
  );

  app.onError((err, c) => {
    const resolved = resolveHttpError(err);
    return c.json(
      {
        code: resolved.code,
        message: resolved.message,
        requestId: c.get("requestId"),
      },
      resolved.status,
    );
  });

  return app;
}
