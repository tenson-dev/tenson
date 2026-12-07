import type { AuthInstance } from "@workspace/auth/server";
import type { Database, FieldCryptoKeyRing } from "@workspace/db";
import type { PermissionCheckMode, PermissionCode } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import type { Redis } from "ioredis";

import { type AuditRouteOptions, createAuditMiddlewareFactory } from "../middlewares/audit";
import { createAuthMiddleware } from "../middlewares/auth";
import { createIdempotencyMiddleware } from "../middlewares/idempotency";
import { requirePermission, requireSuperAdmin } from "../middlewares/permission";
import {
  type ApiRateLimitConfig,
  createRateLimitFactory,
  type RateLimitTier,
} from "../middlewares/rate-limit";
import type { AuthzService } from "../modules/authz/service";
import { createRealtimeEventHub, type RealtimeEventHub } from "../modules/events/hub";
import { DEFAULT_SYNC_EXPORT_MAX_ROWS } from "../modules/excel";
import { createExportsModule, type ExportsModule } from "../modules/exports";
import { createJobsModule, type JobsModule } from "../modules/jobs";
import {
  createSessionGovernanceService,
  type SessionGovernanceService,
} from "../modules/sessions/service";
import {
  createUnconfiguredObjectStorageClient,
  type ObjectStorageClient,
} from "../modules/storage/s3";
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
}

export interface ApiRuntime {
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  sessionGovernance: SessionGovernanceService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  eventHub: RealtimeEventHub;
  jobsModule: JobsModule;
  exportsModule: ExportsModule;
  syncExportMaxRows: number;
  objectStorage: ObjectStorageClient;
  /** General IP-scoped rate limiter shared by public endpoints (e.g. `/api/auth-config`). */
  publicRateLimit: MiddlewareHandler<AppBindings>;
  /**
   * Builds a route's complete security middleware pipeline in the unbreakable canonical order:
   * `Session auth -> tiered rate limit -> optional Super Admin / Permission -> atomic Idempotency -> optional Audit Log`.
   */
  protect: (policy?: RouteSecurityPolicy) => MiddlewareHandler<AppBindings>[];
  /**
   * Idempotently drains long-lived runtime handles owned by `ApiRuntime`
   * (SSE connections first, then BullMQ workers and queues).
   */
  close: () => Promise<void>;
}

export function createApiRuntime(deps: {
  db: Database;
  redis: Redis;
  auth: AuthInstance;
  authzService: AuthzService;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  eventHub?: RealtimeEventHub;
  jobsModule?: JobsModule;
  exportsModule?: ExportsModule;
  syncExportMaxRows?: number;
  objectStorage?: ObjectStorageClient;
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
  const eventHub = deps.eventHub ?? createRealtimeEventHub({ redis: deps.redis });
  const objectStorage = deps.objectStorage ?? createUnconfiguredObjectStorageClient();
  const jobsModule =
    deps.jobsModule ?? createJobsModule({ db: deps.db, redis: deps.redis, objectStorage });
  const exportsModule =
    deps.exportsModule ??
    createExportsModule({
      db: deps.db,
      redis: deps.redis,
      authzService: deps.authzService,
      fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
      objectStorage,
      eventHub,
      queueRegistry: jobsModule.queueRegistry,
    });
  const syncExportMaxRows = deps.syncExportMaxRows ?? DEFAULT_SYNC_EXPORT_MAX_ROWS;
  const sessionGovernance = createSessionGovernanceService(
    deps.auth,
    deps.db,
    deps.redis,
    eventHub,
  );
  const auditFactory = createAuditMiddlewareFactory({
    db: deps.db,
  });

  function resolveRateLimit(tier?: RateLimitTier): MiddlewareHandler<AppBindings> {
    if (tier === "sensitive") return sensitiveRateLimitMiddleware;
    if (tier === "mutation") return mutationRateLimitMiddleware;
    if (tier === "general") return generalRateLimitMiddleware;
    return defaultRateLimitMiddleware;
  }

  let closePromise: Promise<void> | null = null;

  return {
    db: deps.db,
    redis: deps.redis,
    auth: deps.auth,
    authzService: deps.authzService,
    sessionGovernance,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    eventHub,
    jobsModule,
    exportsModule,
    syncExportMaxRows,
    objectStorage,
    publicRateLimit: generalRateLimitMiddleware,
    protect(policy: RouteSecurityPolicy = {}) {
      const middlewares: MiddlewareHandler<AppBindings>[] = [
        policy.allowImpersonationEscape ? impersonationEscapeAuthMiddleware : authMiddleware,
        resolveRateLimit(policy.rateTier),
      ];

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
    close() {
      if (!closePromise) {
        closePromise = (async () => {
          await eventHub.close().catch((error) => {
            console.error("[runtime] error closing SSE event hub", error);
          });
          await exportsModule.close().catch((error) => {
            console.error("[runtime] error closing ExportsModule", error);
          });
          await jobsModule.close().catch((error) => {
            console.error("[runtime] error closing JobsModule", error);
          });
          objectStorage.close();
        })();
      }
      return closePromise;
    },
  };
}
