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
import { createTrustedOriginMiddleware } from "../middlewares/trusted-origin";
import { type AuthzService } from "../modules/authz/service";
import { createLoginLockout } from "../modules/sessions/login-lockout";
import {
  createSessionGovernanceService,
  type SessionGovernanceService,
} from "../modules/sessions/service";
import {
  type BackgroundRuntime,
  type CreateBackgroundRuntimeDeps,
  createBackgroundRuntime,
} from "./background-runtime";
import type { MailNotificationAdapter } from "./mail";
import type { AppBindings } from "./openapi";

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
  /** Disallow changing the target User's personal or security settings during Impersonation. */
  blockImpersonation?: boolean;
  allowPasswordChange?: boolean;
  allowMfaSetup?: boolean;
}

export interface ApiRuntime extends BackgroundRuntime {
  db: Database;
  redis: Redis;
  authzService: AuthzService;
  sessionGovernance: SessionGovernanceService;
  checkSessionOrigin: MiddlewareHandler<AppBindings>;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  /** General IP-scoped rate limiter shared by public endpoints (e.g. `/api/auth-config`). */
  publicRateLimit: MiddlewareHandler<AppBindings>;
  passwordResetRateLimit: MiddlewareHandler<AppBindings>;
  loginRateLimit: MiddlewareHandler<AppBindings>;
  passwordRecoveryRateLimit: MiddlewareHandler<AppBindings>;
  /**
   * Builds a route's complete security middleware pipeline in the unbreakable canonical order:
   * `Session origin -> Session auth -> optional Impersonation guard -> tiered rate limit -> permissions -> Idempotency -> Audit Log`.
   */
  protect: (policy?: RouteSecurityPolicy) => MiddlewareHandler<AppBindings>[];
}

export interface CreateApiRuntimeDeps extends CreateBackgroundRuntimeDeps {
  authSecret: string;
  appUrl: string;
  trustedOrigins?: readonly string[];
  mail?: MailNotificationAdapter;
  rateLimit?: ApiRateLimitConfig;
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
  const authzService = background.authzService;
  const sessionGovernance = createSessionGovernanceService({
    db: deps.db,
    authSecret: deps.authSecret,
    appUrl: deps.appUrl,
    trustedOrigins: deps.trustedOrigins,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    enqueuePasswordReset: (request) => background.mailQueue.addPasswordReset(request),
    eventHub: background.eventHub,
    settings: background.settings,
    loginLockout: createLoginLockout(deps.redis, deps.authSecret),
  });
  const checkSessionOrigin = createTrustedOriginMiddleware(deps.trustedOrigins ?? [deps.appUrl]);
  // A future verified Bearer identity can replace this entire Cookie Session chain.
  // An Authorization header alone must never exempt a request that still uses a Cookie.
  const cookieSession = [
    checkSessionOrigin,
    createAuthMiddleware({ sessionGovernance, authzService }),
  ];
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
    db: deps.db,
    redis: deps.redis,
    authzService,
    sessionGovernance,
    checkSessionOrigin,
    fieldCryptoKeyRing: deps.fieldCryptoKeyRing,
    publicRateLimit: generalRateLimitMiddleware,
    passwordResetRateLimit: rateLimitFactory("passwordReset"),
    loginRateLimit: rateLimitFactory("login"),
    passwordRecoveryRateLimit: rateLimitFactory("passwordRecovery"),
    protect(policy: RouteSecurityPolicy = {}) {
      const middlewares: MiddlewareHandler<AppBindings>[] = policy.allowPasswordChange
        ? [checkSessionOrigin, changePasswordSession]
        : policy.allowMfaSetup
          ? [checkSessionOrigin, mfaSetupSession]
          : [...cookieSession];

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
