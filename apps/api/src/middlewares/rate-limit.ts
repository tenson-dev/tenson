import { ERROR_CODES } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { Redis } from "ioredis";
import { RateLimiterRedis, RateLimiterRes } from "rate-limiter-flexible";

import { DomainError } from "../lib/errors";
import { logger } from "../lib/observability";
import { type AppBindings, resolveActorScopeKey } from "../lib/openapi";
import { REDIS_KEY_PREFIXES } from "../lib/redis-namespaces";

export interface RateLimitTierRule {
  windowMs: number;
  max: number;
}

export interface ApiRateLimitConfig {
  enabled?: boolean;
  general?: RateLimitTierRule;
  mutation?: RateLimitTierRule;
  sensitive?: RateLimitTierRule;
  login?: RateLimitTierRule;
  passwordRecovery?: RateLimitTierRule;
}

export type RateLimitTier = "general" | "mutation" | "sensitive";
type ApiRateLimitTier = RateLimitTier | "login" | "passwordRecovery";

const DEFAULT_RATE_LIMITS: Record<ApiRateLimitTier, RateLimitTierRule> = {
  general: { windowMs: 60_000, max: 300 },
  mutation: { windowMs: 60_000, max: 60 },
  sensitive: { windowMs: 60_000, max: 20 },
  login: { windowMs: 60_000, max: 10 },
  passwordRecovery: { windowMs: 60_000, max: 5 },
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function defaultTierForMethod(method: string): RateLimitTier {
  return MUTATING_METHODS.has(method.toUpperCase()) ? "mutation" : "general";
}

export interface CreateRateLimitFactoryOptions {
  redis: Redis;
  config?: ApiRateLimitConfig;
}

function createTierLimiter(redis: Redis, tier: ApiRateLimitTier, rule: RateLimitTierRule) {
  const points = Math.max(1, Math.floor(rule.max));
  const duration = Math.max(1, Math.ceil(rule.windowMs / 1000));
  return new RateLimiterRedis({
    storeClient: redis,
    keyPrefix: `${REDIS_KEY_PREFIXES.rateLimit}${tier}`,
    points,
    duration,
  });
}

/**
 * Builds a rate-limit middleware factory backed by `rate-limiter-flexible` (`RateLimiterRedis`).
 * Routes declare sensitive-tier overrides declaratively via `runtime.protect({ rateTier: "sensitive" })`
 * rather than relying on detached path regexes.
 */
export function createRateLimitFactory(
  options: CreateRateLimitFactoryOptions,
): (tierOverride?: ApiRateLimitTier) => MiddlewareHandler<AppBindings> {
  const enabled = options.config?.enabled ?? true;
  const tiers: Record<ApiRateLimitTier, RateLimitTierRule> = {
    general: options.config?.general ?? DEFAULT_RATE_LIMITS.general,
    mutation: options.config?.mutation ?? DEFAULT_RATE_LIMITS.mutation,
    sensitive: options.config?.sensitive ?? DEFAULT_RATE_LIMITS.sensitive,
    login: options.config?.login ?? DEFAULT_RATE_LIMITS.login,
    passwordRecovery: options.config?.passwordRecovery ?? DEFAULT_RATE_LIMITS.passwordRecovery,
  };

  const limiters: Record<ApiRateLimitTier, RateLimiterRedis> = {
    general: createTierLimiter(options.redis, "general", tiers.general),
    mutation: createTierLimiter(options.redis, "mutation", tiers.mutation),
    sensitive: createTierLimiter(options.redis, "sensitive", tiers.sensitive),
    login: createTierLimiter(options.redis, "login", tiers.login),
    passwordRecovery: createTierLimiter(options.redis, "passwordRecovery", tiers.passwordRecovery),
  };

  return (tierOverride?: ApiRateLimitTier) =>
    createMiddleware<AppBindings>(async (c, next) => {
      if (!enabled) {
        await next();
        return undefined;
      }

      const tier = tierOverride ?? defaultTierForMethod(c.req.method);
      const limiter = limiters[tier];
      const actorKey = resolveActorScopeKey(c);

      try {
        const result = await limiter.consume(actorKey);
        const resetSeconds = Math.max(1, Math.ceil(result.msBeforeNext / 1000));
        c.header("RateLimit-Limit", String(limiter.points));
        c.header("RateLimit-Remaining", String(Math.max(0, result.remainingPoints)));
        c.header("RateLimit-Reset", String(resetSeconds));
      } catch (error) {
        if (error instanceof RateLimiterRes) {
          const resetSeconds = Math.max(1, Math.ceil(error.msBeforeNext / 1000));
          c.header("RateLimit-Limit", String(limiter.points));
          c.header("RateLimit-Remaining", "0");
          c.header("RateLimit-Reset", String(resetSeconds));
          c.header("Retry-After", String(resetSeconds));
          return c.json(
            {
              code: ERROR_CODES.RATE_LIMITED,
              message: "请求过于频繁，请稍后再试",
              requestId: c.get("requestId"),
            },
            429,
          );
        }

        // Sign-in and reset email issuance both require a successful rate-limit check.
        const failClosed = tier === "login" || tier === "passwordRecovery";
        logger.error(
          {
            scope: "[rate-limit]",
            tier,
            actorKey,
            err: error,
          },
          failClosed
            ? "[rate-limit] Redis evaluation failed and the authentication request was rejected"
            : "[rate-limit] Redis evaluation failed; failing open",
        );
        if (failClosed) {
          const operation = tier === "login" ? "登录" : "密码找回";
          throw new DomainError(
            503,
            ERROR_CODES.SERVICE_UNAVAILABLE,
            `${operation}服务暂不可用，请稍后重试。`,
          );
        }
      }

      await next();
      return undefined;
    });
}
