import {
  ERROR_CODES,
  hasPermissions,
  type PermissionCheckMode,
  type PermissionCode,
} from "@workspace/shared";
import { createMiddleware } from "hono/factory";

import type { AppBindings } from "../lib/openapi";

/**
 * Layer-2 declarative Permission middleware (ADR-0003 / ADR-0005).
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
      return c.json(
        {
          code: ERROR_CODES.UNAUTHORIZED,
          message: "Unauthorized",
          requestId: c.get("requestId"),
        },
        401,
      );
    }

    if (!hasPermissions(authz.permissions, authz.isSuperAdmin, required, mode)) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "Insufficient permissions",
          requestId: c.get("requestId"),
        },
        403,
      );
    }

    await next();
    return undefined;
  });
}
