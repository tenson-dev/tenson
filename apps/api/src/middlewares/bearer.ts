import { ERROR_CODES } from "@tenson/shared";
import { createMiddleware } from "hono/factory";

import { jsonHttpError } from "../lib/errors";
import { applyRequestPreferences } from "../lib/http/i18n";
import { type AppBindings, resolveRequestClientIp } from "../lib/http/openapi";
import { setRequestLogActor } from "../lib/infra/observability";
import type { createApiKeyService } from "../modules/api-keys/service";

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
) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const id = c.get("apiKeyId");
    if (!id) return next();
    // Check the credential again after rate limiting in case revocation won the race.
    const active = await apiKeys.recordUse(id, resolveRequestClientIp(c));
    if (!active) {
      c.header("WWW-Authenticate", 'Bearer realm="api"');
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }
    return next();
  });
}
