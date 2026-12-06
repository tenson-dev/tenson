import type { AuthInstance } from "@workspace/auth/server";
import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { PermissionCheckMode, PermissionCode } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import type { Redis } from "ioredis";

import { type AuditRouteOptions, createAuditMiddlewareFactory } from "../middlewares/audit";
import { createAuthMiddleware } from "../middlewares/auth";
import { createIdempotencyMiddleware } from "../middlewares/idempotency";
import { requirePermission } from "../middlewares/permission";
import { type ApiRateLimitConfig, createRateLimitMiddleware } from "../middlewares/rate-limit";
import type { AuthzService } from "../modules/authz/service";
import {
  createSessionGovernanceService,
  type SessionGovernanceService,
} from "../modules/sessions/service";
import { apiErrorResponseSchema, type AppBindings } from "./openapi";

export type ApiErrorStatus = 400 | 401 | 403 | 404 | 409;

const STANDARD_ERROR_DESCRIPTIONS: Record<ApiErrorStatus, string> = {
  400: "Validation or domain rule error",
  401: "Unauthenticated",
  403: "Forbidden",
  404: "Resource not found",
  409: "Conflict",
};

type ErrorResponseEntry = {
  description: string;
  content: { "application/json": { schema: typeof apiErrorResponseSchema } };
};

/**
 * Generates typed OpenAPI error response entries for standard 4xx status codes so routes do not
 * duplicate `apiErrorResponseSchema` blocks across every endpoint (ADR-0002).
 */
export function errorResponses<const T extends readonly ApiErrorStatus[]>(
  ...statuses: T
): Record<T[number], ErrorResponseEntry> {
  const entries = {} as Record<T[number], ErrorResponseEntry>;
  for (const status of statuses) {
    entries[status as T[number]] = {
      description: STANDARD_ERROR_DESCRIPTIONS[status],
      content: { "application/json": { schema: apiErrorResponseSchema } },
    };
  }
  return entries;
}

export interface ApiRuntime {
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  sessionGovernance: SessionGovernanceService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  /**
   * Builds route-local middleware (`RouteConfig.middleware`) that runs Session auth followed by
   * optional declarative Permission enforcement strictly before Zod validation, eliminating
   * detached `router.use` path/method duplication and `{id}`/`:id` drift.
   */
  guard: (
    permission?: PermissionCode | readonly PermissionCode[],
    mode?: PermissionCheckMode,
  ) => MiddlewareHandler<AppBindings>[];
  /**
   * Auth middleware allowing an active Impersonation Session to escape via stop-impersonating
   * even if the impersonated target User has been disabled.
   */
  impersonationEscapeGuard: () => MiddlewareHandler<AppBindings>[];
  /**
   * Route-local Audit Log middleware recording actor, Impersonation operator, redacted request,
   * optional core-entity before/after Diff, duration, status code, and source IP into `sys_audit_logs`.
   */
  audit: (action: string, options?: AuditRouteOptions) => MiddlewareHandler<AppBindings>;
}

export function createApiRuntime(deps: {
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  trustedProxies?: string[];
  rateLimit?: ApiRateLimitConfig;
}): ApiRuntime {
  const authMiddleware = createAuthMiddleware({
    auth: deps.auth,
    db: deps.db,
    authzService: deps.authzService,
  });
  const impersonationEscapeAuthMiddleware = createAuthMiddleware({
    auth: deps.auth,
    db: deps.db,
    authzService: deps.authzService,
    allowBannedWhenImpersonating: true,
  });
  const rateLimitMiddleware = createRateLimitMiddleware({
    redis: deps.redis,
    config: deps.rateLimit,
    trustedProxies: deps.trustedProxies,
  });
  const idempotencyMiddleware = createIdempotencyMiddleware({
    redis: deps.redis,
    trustedProxies: deps.trustedProxies,
  });
  const sessionGovernance = createSessionGovernanceService(deps.auth, deps.db);
  const auditFactory = createAuditMiddlewareFactory({
    db: deps.db,
    trustedProxies: deps.trustedProxies,
  });

  return {
    db: deps.db,
    redis: deps.redis,
    auth: deps.auth,
    authzService: deps.authzService,
    sessionGovernance,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    guard(permission, mode = "ALL") {
      if (!permission) {
        return [authMiddleware, rateLimitMiddleware, idempotencyMiddleware];
      }
      return [
        authMiddleware,
        rateLimitMiddleware,
        requirePermission(permission, mode),
        idempotencyMiddleware,
      ];
    },
    impersonationEscapeGuard() {
      return [impersonationEscapeAuthMiddleware, rateLimitMiddleware, idempotencyMiddleware];
    },
    audit(action, options) {
      return auditFactory(action, options);
    },
  };
}
