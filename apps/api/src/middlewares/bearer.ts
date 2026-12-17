import { ERROR_CODES } from "@workspace/shared";
import { createMiddleware } from "hono/factory";

import type { BackgroundRuntime } from "../lib/background-runtime";
import { DomainError, jsonHttpError } from "../lib/errors";
import { applyRequestPreferences } from "../lib/i18n";
import { setRequestLogActor } from "../lib/observability";
import { type AppBindings, resolveRequestClientIp } from "../lib/openapi";
import type { createApiKeyService } from "../modules/api-keys/service";
import { requireAuthzContext } from "./auth";

export function createBearerMiddleware(
  apiKeys: Pick<ReturnType<typeof createApiKeyService>, "authenticate">,
) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const token = /^Bearer (tak_[A-Za-z0-9_-]{43})$/i.exec(
      c.req.header("Authorization") ?? "",
    )?.[1];
    const identity = token && (await apiKeys.authenticate(token));
    if (!identity) {
      c.header("WWW-Authenticate", 'Bearer realm="api"');
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }
    c.set("apiKeyId", identity.id);
    c.set("authz", identity.authz);
    applyRequestPreferences(c, { user: identity.preferences });
    setRequestLogActor({ userId: identity.authz.userId });
    await next();
  });
}

export function createBearerUsageMiddleware(
  apiKeys: Pick<ReturnType<typeof createApiKeyService>, "recordUse">,
  metering: BackgroundRuntime["metering"],
) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const id = c.get("apiKeyId");
    if (!id) return next();
    // Check the credential again after rate limiting in case revocation won the race.
    const actor = requireAuthzContext(c);
    const active = await apiKeys.recordUse(id, resolveRequestClientIp(c), actor, !!metering);
    if (!active) {
      c.header("WWW-Authenticate", 'Bearer realm="api"');
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }
    if (metering) {
      const usage = {
        userId: actor.userId,
        deptId: actor.deptId,
        quantity: 1n,
        apiKeyId: id,
        traceId: c.get("requestId"),
        metricCode: "api.requests",
      } as const;
      const result = await metering.guard.consume(active.quotas, usage).catch((cause: unknown) => {
        throw new DomainError(
          503,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          "errors.unavailable",
          undefined,
          { cause },
        );
      });
      if (result.status === 429) {
        c.header("RateLimit-Remaining", "0");
        c.header("RateLimit-Reset", String(result.retryAfter));
        c.header("Retry-After", String(result.retryAfter));
        return jsonHttpError(c, 429, ERROR_CODES.RATE_LIMITED, "errors.rateLimited");
      }
      if (result.status === 402)
        return jsonHttpError(c, 402, ERROR_CODES.RATE_LIMITED, "errors.quotaExceeded");
      metering.record(usage);
    }
    return next();
  });
}
