import { randomUUID } from "node:crypto";

import { Scalar } from "@scalar/hono-api-reference";
import type { AuthInstance } from "@workspace/auth/server";
import {
  AuthorizationGuardError,
  createDb,
  createFieldCryptoKeyRing,
  type Database,
  type FieldCryptoKeyRing,
} from "@workspace/db";
import { ERROR_CODES, type ErrorCode } from "@workspace/shared";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { DomainError } from "./lib/errors";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import { createApiRuntime } from "./lib/runtime";
import { type ApiRateLimitConfig, createRateLimitMiddleware } from "./middlewares/rate-limit";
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

function extractPgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string" && /^\d{5}$/.test(direct)) {
    return direct;
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === "object") {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === "string" && /^\d{5}$/.test(causeCode)) {
      return causeCode;
    }
  }
  return null;
}

function extractBetterAuthApiError(
  err: unknown,
): { status: ContentfulStatusCode; message: string } | null {
  if (!err || typeof err !== "object") return null;
  const candidate = err as {
    name?: unknown;
    statusCode?: unknown;
    body?: { message?: unknown };
    message?: unknown;
  };
  if (
    candidate.name === "APIError" &&
    typeof candidate.statusCode === "number" &&
    candidate.statusCode >= 400 &&
    candidate.statusCode < 500
  ) {
    const bodyMessage =
      typeof candidate.body?.message === "string" && candidate.body.message.length > 0
        ? candidate.body.message
        : typeof candidate.message === "string" && candidate.message.length > 0
          ? candidate.message
          : "Authentication request failed";
    return {
      status: candidate.statusCode as ContentfulStatusCode,
      message: bodyMessage,
    };
  }
  return null;
}

function mapStatusToErrorCode(status: number): ErrorCode {
  switch (status) {
    case 400:
      return ERROR_CODES.VALIDATION_ERROR;
    case 401:
      return ERROR_CODES.UNAUTHORIZED;
    case 403:
      return ERROR_CODES.FORBIDDEN;
    case 404:
      return ERROR_CODES.NOT_FOUND;
    case 409:
      return ERROR_CODES.CONFLICT;
    case 429:
      return ERROR_CODES.RATE_LIMITED;
    case 503:
      return ERROR_CODES.SERVICE_UNAVAILABLE;
    default:
      return ERROR_CODES.INTERNAL_ERROR;
  }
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
  const runtime = createApiRuntime({
    db,
    redis: deps.redis,
    auth: deps.auth,
    authzService,
    fieldCryptoKeyRing,
    trustedProxies: deps.trustedProxies,
    rateLimit: deps.rateLimit,
  });
  const publicRateLimit = createRateLimitMiddleware({
    redis: deps.redis,
    config: deps.rateLimit,
    trustedProxies: deps.trustedProxies,
  });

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
    if (err instanceof DomainError) {
      return c.json(
        {
          code: err.code,
          message: err.message,
          requestId: c.get("requestId"),
        },
        err.status,
      );
    }

    if (err instanceof AuthorizationGuardError) {
      const status: ContentfulStatusCode =
        err.code === "FORBIDDEN" ? 403 : err.code === "CONFLICT" ? 409 : 400;
      return c.json(
        {
          code: err.code,
          message: err.message,
          requestId: c.get("requestId"),
        },
        status,
      );
    }

    if (err instanceof HTTPException) {
      const status = err.status as ContentfulStatusCode;
      return c.json(
        {
          code: mapStatusToErrorCode(err.status),
          message: err.message || "Request failed",
          requestId: c.get("requestId"),
        },
        status,
      );
    }

    const betterAuthError = extractBetterAuthApiError(err);
    if (betterAuthError) {
      return c.json(
        {
          code: mapStatusToErrorCode(betterAuthError.status),
          message: betterAuthError.message,
          requestId: c.get("requestId"),
        },
        betterAuthError.status,
      );
    }

    const pgCode = extractPgErrorCode(err);
    if (pgCode === "23505") {
      return c.json(
        {
          code: ERROR_CODES.CONFLICT,
          message: "资源已存在或违反唯一性约束",
          requestId: c.get("requestId"),
        },
        409,
      );
    }
    if (pgCode === "23503") {
      return c.json(
        {
          code: ERROR_CODES.CONFLICT,
          message: "存在关联数据约束，操作无法完成",
          requestId: c.get("requestId"),
        },
        409,
      );
    }

    return c.json(
      {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "Internal server error",
        requestId: c.get("requestId"),
      },
      500,
    );
  });

  return app;
}
