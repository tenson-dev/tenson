import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { PermissionCheckMode, PermissionCode } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import type { Redis } from "ioredis";

import { type AuditRouteOptions, createAuditMiddlewareFactory } from "../middlewares/audit";
import { blockImpersonation, createAuthMiddleware } from "../middlewares/auth";
import { createIdempotencyMiddleware } from "../middlewares/idempotency";
import { requirePermission, requireSuperAdmin } from "../middlewares/permission";
import {
  type ApiRateLimitConfig,
  createRateLimitFactory,
  type RateLimitTier,
} from "../middlewares/rate-limit";
import type { AuthzService } from "../modules/authz/service";
import type { ConfigRuntimeReader } from "../modules/configs/service";
import type { RealtimeEventHub } from "../modules/events/hub";
import type { ExportDefinitionRegistry, ExportsModule } from "../modules/exports";
import type { JobsModule } from "../modules/jobs";
import type { JobHandlerRegistry } from "../modules/jobs/registry";
import type { AuthInstance } from "../modules/sessions/engine";
import {
  createSessionGovernanceService,
  type SessionGovernanceService,
} from "../modules/sessions/service";
import type { FileStorageService, ObjectStorageClient } from "../modules/storage";
import { type BackgroundRuntime, createBackgroundRuntime } from "./background-runtime";
import { apiErrorResponseSchema, type AppBindings, jsonResponse } from "./openapi";

export type ApiErrorStatus = 400 | 401 | 403 | 404 | 409 | 429 | 503;

const STANDARD_ERROR_DESCRIPTIONS: Record<ApiErrorStatus, string> = {
  400: "Validation or domain rule error",
  401: "Unauthenticated",
  403: "Forbidden",
  404: "Resource not found",
  409: "Conflict",
  429: "Rate limit exceeded",
  503: "Service unavailable",
};

type ErrorResponseEntry = ReturnType<typeof jsonResponse<typeof apiErrorResponseSchema>>;

/**
 * Generates typed OpenAPI error response entries for standard 4xx status codes so routes do not
 * duplicate `apiErrorResponseSchema` blocks across every endpoint (ADR-0002).
 */
export function errorResponses<const T extends readonly ApiErrorStatus[]>(
  ...statuses: T
): Record<T[number], ErrorResponseEntry> {
  const entries = {} as Record<T[number], ErrorResponseEntry>;
  for (const status of statuses) {
    entries[status as T[number]] = jsonResponse(
      STANDARD_ERROR_DESCRIPTIONS[status],
      apiErrorResponseSchema,
    );
  }
  return entries;
}

export interface RouteSecurityPolicy {
  /** Require an explicit Super Admin Role (non-Super-Admin receives 403 regardless of Permissions). */
  superAdminOnly?: boolean;
  /** Optional declarative Permission code(s) required after Session auth. */
  permission?: PermissionCode | readonly PermissionCode[];
  /** Multi-permission matching mode (defaults to `"ALL"`). */
  mode?: PermissionCheckMode;
  /** Optional Audit Log action string or `{ action, failClosedRequestFields, mutationsOnly }` config. */
  audit?: string | ({ action: string } & AuditRouteOptions);
  /** Explicit rate-limit tier override (defaults to `"mutation"` on writes, `"general"` on reads). */
  rateTier?: RateLimitTier;
  /** Allow an active Impersonation Session to escape even if the target User is disabled. */
  allowImpersonationEscape?: boolean;
  /** Disallow changing the target User's personal or security settings during Impersonation. */
  blockImpersonation?: boolean;
}

export interface ApiRuntime extends BackgroundRuntime {
  db: Database;
  redis: Redis;
  authzService: AuthzService;
  sessionGovernance: SessionGovernanceService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  /** General IP-scoped rate limiter shared by public endpoints (e.g. `/api/auth-config`). */
  publicRateLimit: MiddlewareHandler<AppBindings>;
  publicSensitiveRateLimit: MiddlewareHandler<AppBindings>;
  loginRateLimit: MiddlewareHandler<AppBindings>;
  passwordRecoveryRateLimit: MiddlewareHandler<AppBindings>;
  /**
   * Builds a route's complete security middleware pipeline in the unbreakable canonical order:
   * `Session auth -> optional Impersonation guard -> tiered rate limit -> permissions -> Idempotency -> Audit Log`.
   */
  protect: (policy?: RouteSecurityPolicy) => MiddlewareHandler<AppBindings>[];
}

export function createApiRuntime(deps: {
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  eventHub?: RealtimeEventHub;
  jobHandlerRegistry?: JobHandlerRegistry;
  exportRegistry?: ExportDefinitionRegistry;
  jobsModule?: JobsModule;
  exportsModule?: ExportsModule;
  syncExportMaxRows?: number;
  objectStorage?: ObjectStorageClient;
  fileStorage?: FileStorageService;
  configReader?: ConfigRuntimeReader;
  rateLimit?: ApiRateLimitConfig;
}): ApiRuntime {
  const rateLimitFactory = createRateLimitFactory({
    redis: deps.redis,
    config: deps.rateLimit,
  });
  const defaultRateLimitMiddleware = rateLimitFactory();
  const sensitiveRateLimitMiddleware = rateLimitFactory("sensitive");
  const generalRateLimitMiddleware = rateLimitFactory("general");
  const mutationRateLimitMiddleware = rateLimitFactory("mutation");

  const idempotencyMiddleware = createIdempotencyMiddleware({
    redis: deps.redis,
  });

  const background = createBackgroundRuntime({
    db: deps.db,
    redis: deps.redis,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    objectStorage: deps.objectStorage,
    fileStorage: deps.fileStorage,
    configReader: deps.configReader,
    eventHub: deps.eventHub,
    jobHandlerRegistry: deps.jobHandlerRegistry,
    exportRegistry: deps.exportRegistry,
    jobsModule: deps.jobsModule,
    exportsModule: deps.exportsModule,
    syncExportMaxRows: deps.syncExportMaxRows,
  });

  const sessionGovernance = createSessionGovernanceService(
    deps.auth,
    deps.db,
    deps.redis,
    background.eventHub,
  );
  const authMiddleware = createAuthMiddleware({
    sessionGovernance,
    db: deps.db,
    authzService: deps.authzService,
  });
  const impersonationEscapeAuthMiddleware = createAuthMiddleware({
    sessionGovernance,
    db: deps.db,
    authzService: deps.authzService,
    allowBannedWhenImpersonating: true,
  });
  const auditFactory = createAuditMiddlewareFactory({
    db: deps.db,
  });

  function resolveRateLimit(tier?: RateLimitTier): MiddlewareHandler<AppBindings> {
    if (tier === "sensitive") return sensitiveRateLimitMiddleware;
    if (tier === "mutation") return mutationRateLimitMiddleware;
    if (tier === "general") return generalRateLimitMiddleware;
    return defaultRateLimitMiddleware;
  }

  return {
    ...background,
    db: deps.db,
    redis: deps.redis,
    authzService: deps.authzService,
    sessionGovernance,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    publicRateLimit: generalRateLimitMiddleware,
    publicSensitiveRateLimit: sensitiveRateLimitMiddleware,
    loginRateLimit: rateLimitFactory("login"),
    passwordRecoveryRateLimit: rateLimitFactory("passwordRecovery"),
    protect(policy: RouteSecurityPolicy = {}) {
      const middlewares: MiddlewareHandler<AppBindings>[] = [
        policy.allowImpersonationEscape ? impersonationEscapeAuthMiddleware : authMiddleware,
      ];

      if (policy.blockImpersonation) middlewares.push(blockImpersonation);
      middlewares.push(resolveRateLimit(policy.rateTier));

      if (policy.superAdminOnly) {
        middlewares.push(requireSuperAdmin());
      }

      if (policy.permission) {
        middlewares.push(requirePermission(policy.permission, policy.mode ?? "ALL"));
      }

      middlewares.push(idempotencyMiddleware);

      if (policy.audit) {
        if (typeof policy.audit === "string") {
          middlewares.push(auditFactory(policy.audit));
        } else {
          const { action, ...auditOptions } = policy.audit;
          middlewares.push(auditFactory(action, auditOptions));
        }
      }

      return middlewares;
    },
  };
}
