import { randomUUID } from "node:crypto";

import { Scalar } from "@scalar/hono-api-reference";
import { ERROR_CODES, type ErrorCode } from "@workspace/shared";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Redis } from "ioredis";
import type { Pool } from "pg";

import { createOpenAPIApp, OPENAPI_DOCUMENT_CONFIG } from "./lib/openapi";
import { createHealthRoute } from "./modules/health/route";

export interface AppDeps {
  pool: Pool;
  redis: Redis;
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

  app.use("*", async (c, next) => {
    const requestId = c.req.header("x-request-id") ?? randomUUID();
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);
    await next();
  });

  app.route("/", createHealthRoute(deps));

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
