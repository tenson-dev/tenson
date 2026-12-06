import { randomUUID } from "node:crypto";

import { Scalar } from "@scalar/hono-api-reference";
import {
  type AuthInstance,
  DEFAULT_TRUSTED_PROXIES,
  extractClientIp,
} from "@workspace/auth/server";
import {
  createDb,
  createFieldCryptoKeyRing,
  type Database,
  type FieldCryptoKeyRing,
} from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import { secureHeaders } from "hono/secure-headers";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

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
import { createHealthRoute } from "./modules/health/route";
import { createLogsRoute } from "./modules/logs/route";
import { createMeRoute } from "./modules/me/route";
import { createNoticesRoute } from "./modules/notices/route";
import { createRolesRoute } from "./modules/roles/route";
import { createSessionsRoute } from "./modules/sessions/route";
import { createUsersRoute } from "./modules/users/route";

const FALLBACK_NON_PROD_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export interface AppDeps {
  pool: Pool;
  db?: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService?: AuthzService;
  captchaPublicConfig?: PublicCaptchaConfig;
  trustedProxies?: string[];
  fieldCryptoKeyRing?: FieldCryptoKeyRing;
  rateLimit?: ApiRateLimitConfig;
}

export function createApp(deps: AppDeps) {
  const app = createOpenAPIApp();
  const db = deps.db ?? createDb(deps.pool);
  const authzService = deps.authzService ?? createAuthzService(db, deps.redis);
  const fieldCryptoKeyRing =
    deps.fieldCryptoKeyRing ??
    (() => {
      if (process.env.NODE_ENV === "production") {
        throw new Error("fieldCryptoKeyRing is required when NODE_ENV=production");
      }
      return createFieldCryptoKeyRing({
        primaryVersion: "v1",
        primaryKeyHex: FALLBACK_NON_PROD_ENCRYPTION_KEY,
      });
    })();
  const trustedProxies = deps.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const runtime = createApiRuntime({
    db,
    redis: deps.redis,
    auth: deps.auth,
    authzService,
    fieldCryptoKeyRing,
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
