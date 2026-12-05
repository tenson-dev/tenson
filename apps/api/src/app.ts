import { randomUUID } from "node:crypto";

import { Scalar } from "@scalar/hono-api-reference";
import type { AuthInstance } from "@workspace/auth/server";
import { AuthorizationGuardError, createDb, type Database } from "@workspace/db";
import { ERROR_CODES, type ErrorCode } from "@workspace/shared";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { DomainError } from "./lib/errors";
import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import { createAuthConfigRoute, type PublicCaptchaConfig } from "./modules/auth-config/route";
import { createAuthzRoute } from "./modules/authz/route";
import { type AuthzService, createAuthzService } from "./modules/authz/service";
import { createDepartmentsRoute } from "./modules/departments/route";
import { createHealthRoute } from "./modules/health/route";
import { createMeRoute } from "./modules/me/route";
import { createRolesRoute } from "./modules/roles/route";
import { createSessionsRoute } from "./modules/sessions/route";
import { createUsersRoute } from "./modules/users/route";

export interface AppDeps {
  pool: Pool;
  db?: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService?: AuthzService;
  captchaPublicConfig?: PublicCaptchaConfig;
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

  app.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? randomUUID();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);
    await next();
  });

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
  app.route("/", createMeRoute(deps.auth, deps.pool, authzService));
  app.route("/", createAuthzRoute(deps.auth, deps.pool, authzService));
  app.route("/", createDepartmentsRoute(deps.auth, deps.pool, db, authzService));
  app.route("/", createRolesRoute(deps.auth, deps.pool, db, authzService));
  app.route("/", createUsersRoute(deps.auth, deps.pool, db, authzService));
  app.route("/", createSessionsRoute(deps.auth, deps.pool, authzService));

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
