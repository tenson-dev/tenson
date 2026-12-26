import {
  ERROR_CODES,
  hasPermissions,
  type PermissionCheckMode,
  type PermissionCode,
} from "@tenson/shared";
import { createMiddleware } from "hono/factory";

import { jsonHttpError } from "../lib/errors";
import type { AppBindings } from "../lib/http/openapi";

/**
 * Layer-2 declarative Permission middleware (ADR-0005 / ADR-0011).
 * Must run after `createAuthMiddleware`. Super Admin bypasses permission checks;
 * missing required permissions return unified `403 FORBIDDEN`.
 */
export function requirePermission(
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const authz = c.get("authz");
    if (!authz) {
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }

    if (!hasPermissions(authz.permissions, authz.isSuperAdmin, required, mode)) {
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.forbidden");
    }

    await next();
    return undefined;
  });
}

/**
 * Layer-2 strict Super Admin guard. Must run after `createAuthMiddleware` and before
 * `idempotencyMiddleware` so non-Super-Admin Users cannot allocate idempotency locks.
 */
export function requireSuperAdmin() {
  return createMiddleware<AppBindings>(async (c, next) => {
    const authz = c.get("authz");
    if (!authz) {
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }

    if (!authz.isSuperAdmin) {
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.superAdminRequired");
    }

    await next();
    return undefined;
  });
}
