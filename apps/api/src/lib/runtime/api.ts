import type { Database, DbPool, FieldCryptoKeyRing } from "@tenson/db";
import type { PermissionCheckMode, PermissionCode } from "@tenson/shared";
import type { MiddlewareHandler } from "hono";
import { every } from "hono/combine";
import { createMiddleware } from "hono/factory";
import type { Redis } from "ioredis";

import { type AuditRouteOptions, createAuditMiddlewareFactory } from "../../middlewares/audit";
import { blockImpersonation, createAuthMiddleware } from "../../middlewares/auth";
import { createBearerMiddleware, createBearerUsageMiddleware } from "../../middlewares/bearer";
import { createIdempotencyMiddleware } from "../../middlewares/idempotency";
import { requirePermission, requireSuperAdmin } from "../../middlewares/permission";
import {
  type ApiRateLimitConfig,
  createRateLimitFactory,
  type RateLimitTier,
} from "../../middlewares/rate-limit";
import { createTrustedOriginMiddleware } from "../../middlewares/trusted-origin";
import { createApiKeyService } from "../../modules/api-keys/service";
import { type AuthzService } from "../../modules/authz/service";
import {
  checkDiagnosticHealth,
  createDiagnosticSnapshot,
} from "../../modules/monitor/diagnostics/snapshot";
import { createQueueMonitorService } from "../../modules/monitor/queues/service";
import { type SessionGovernanceService } from "../../modules/sessions/service";
import type { IdentityProvider } from "../../modules/sso/providers";
import { createSsoService } from "../../modules/sso/service";
import type { AppBindings } from "../http/openapi";
import type { MailNotificationAdapter } from "../infra/mail";
import {
  type BackgroundRuntime,
  type CreateBackgroundRuntimeDeps,
  createBackgroundRuntime,
} from "./background-runtime";

export interface RouteSecurityPolicy {
  /** Require an explicit Super Admin Role (non-Super-Admin receives 403 regardless of Permissions). */
  superAdminOnly?: boolean;
  /** Optional declarative Permission code(s) required after Session auth. */
  permission?: PermissionCode | readonly PermissionCode[];
  /** Multi-permission matching mode (defaults to `"ALL"`). */
  mode?: PermissionCheckMode;
  /** Optional Audit Log action string or `{ action, failClosedRequestFields, omitRequestBody }` config. */
  audit?: string | ({ action: string } & AuditRouteOptions);
  /** Explicit rate-limit tier override (defaults to `"mutation"` on writes, `"general"` on reads). */
  rateTier?: RateLimitTier;
  /** Disallow changing the target User's personal or security settings during Impersonation. */
  blockImpersonation?: boolean;
  /** Multipart routes may need to hash the full upload up to their HTTP body limit. */
  idempotencyMaxRequestBytes?: number;
  cookieOnly?: boolean;
  allowPasswordChange?: boolean;
  allowMfaSetup?: boolean;
}

export interface ApiRuntime extends BackgroundRuntime {
  appUrl: string;
  db: Database;
  redis: Redis;
  authzService: AuthzService;
  sessionGovernance: SessionGovernanceService;
  sso: ReturnType<typeof createSsoService>;
  apiKeys: ReturnType<typeof createApiKeyService>;
  diagnosticHealth: () => ReturnType<typeof checkDiagnosticHealth>;
  diagnosticSnapshot: ReturnType<typeof createDiagnosticSnapshot>;
  queueMonitor: ReturnType<typeof createQueueMonitorService>;
  checkSessionOrigin: MiddlewareHandler<AppBindings>;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  /** General IP-scoped rate limiter shared by public endpoints (e.g. `/api/auth-config`). */
  publicRateLimit: MiddlewareHandler<AppBindings>;
  passwordResetRateLimit: MiddlewareHandler<AppBindings>;
  loginRateLimit: MiddlewareHandler<AppBindings>;
  passwordRecoveryRateLimit: MiddlewareHandler<AppBindings>;
  /**
   * Builds a route's complete security middleware pipeline in the unbreakable canonical order:
   * Identity (trusted-origin Cookie Session or verified Bearer), Impersonation guard, tiered limit,
   * credential use, Permission checks, Idempotency and Audit Log.
   */
  protect: (policy?: RouteSecurityPolicy) => MiddlewareHandler<AppBindings>[];
}

export interface CreateApiRuntimeDeps extends CreateBackgroundRuntimeDeps {
  pool: DbPool;
  probeRedis: Redis;
  enableEmbeddedWorkers?: boolean;
  environment?: "development" | "test" | "production";
  authSecret: string;
  appUrl: string;
  trustedOrigins?: readonly string[];
  mail?: MailNotificationAdapter;
  rateLimit?: ApiRateLimitConfig;
  identityProviders?: readonly IdentityProvider[];
}

export function createApiRuntime(deps: CreateApiRuntimeDeps): ApiRuntime {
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

  const background = createBackgroundRuntime(deps);
  const queueMonitor = createQueueMonitorService(deps.redis);
  const authzService = background.authzService;
  const sessionGovernance = background.sessionGovernance!;
  const checkSessionOrigin = createTrustedOriginMiddleware(deps.trustedOrigins ?? [deps.appUrl]);
  const apiKeys = createApiKeyService(deps.db, deps.authSecret, authzService, background.settings);
  const bearer = createBearerMiddleware(apiKeys);
  const recordBearerUsage = createBearerUsageMiddleware(apiKeys);
  const cookieSession = [
    checkSessionOrigin,
    createAuthMiddleware({ sessionGovernance, authzService }),
  ];
  const cookieIdentity = every(...cookieSession);
  const apiIdentity = createMiddleware<AppBindings>((c, next) =>
    c.req.header("Authorization")?.toLowerCase().startsWith("bearer tak_")
      ? bearer(c, next)
      : cookieIdentity(c, next),
  );
  const changePasswordSession = createAuthMiddleware({
    sessionGovernance,
    allowPasswordChange: true,
    allowMfaSetup: true,
  });
  const mfaSetupSession = createAuthMiddleware({
    sessionGovernance,
    allowMfaSetup: true,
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
    queueMonitor,
    diagnosticHealth: () =>
      checkDiagnosticHealth({
        pool: deps.pool,
        probeRedis: deps.probeRedis,
        storage: background.objectStorage,
        scanner: deps.fileScanner,
      }),
    diagnosticSnapshot: createDiagnosticSnapshot({
      pool: deps.pool,
      db: deps.db,
      redis: deps.redis,
      probeRedis: deps.probeRedis,
      enableEmbeddedWorkers: deps.enableEmbeddedWorkers ?? false,
      environment: deps.environment ?? "development",
      settings: background.settings,
      storage: background.objectStorage,
      scanner: deps.fileScanner,
      queueMonitor,
    }),
    async close() {
      await queueMonitor.close();
      await background.close();
    },
    appUrl: deps.appUrl,
    db: deps.db,
    redis: deps.redis,
    authzService,
    sessionGovernance,
    apiKeys,
    sso: createSsoService({ ...deps, providers: deps.identityProviders ?? [], sessionGovernance }),
    checkSessionOrigin,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    publicRateLimit: generalRateLimitMiddleware,
    passwordResetRateLimit: rateLimitFactory("passwordReset"),
    loginRateLimit: rateLimitFactory("login"),
    passwordRecoveryRateLimit: rateLimitFactory("passwordRecovery"),
    protect(policy: RouteSecurityPolicy = {}) {
      const acceptsBearer =
        policy.permission &&
        !policy.cookieOnly &&
        !policy.superAdminOnly &&
        !policy.allowPasswordChange &&
        !policy.allowMfaSetup;
      const middlewares: MiddlewareHandler<AppBindings>[] = policy.allowPasswordChange
        ? [checkSessionOrigin, changePasswordSession]
        : policy.allowMfaSetup
          ? [checkSessionOrigin, mfaSetupSession]
          : acceptsBearer
            ? [apiIdentity]
            : [...cookieSession];

      if (policy.blockImpersonation) middlewares.push(blockImpersonation);
      middlewares.push(resolveRateLimit(policy.rateTier));
      if (acceptsBearer) middlewares.push(recordBearerUsage);

      if (policy.superAdminOnly) {
        middlewares.push(requireSuperAdmin());
      }

      if (policy.permission) {
        middlewares.push(requirePermission(policy.permission, policy.mode ?? "ALL"));
      }

      middlewares.push(
        policy.idempotencyMaxRequestBytes === undefined
          ? idempotencyMiddleware
          : createIdempotencyMiddleware({
              redis: deps.redis,
              maxRequestBytes: policy.idempotencyMaxRequestBytes,
            }),
      );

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
