import { ERROR_CODES } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { Redis } from "ioredis";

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
}

const DEFAULT_RATE_LIMITS: Record<"general" | "mutation" | "sensitive", RateLimitTierRule> = {
  general: { windowMs: 60_000, max: 300 },
  mutation: { windowMs: 60_000, max: 60 },
  sensitive: { windowMs: 60_000, max: 20 },
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const RATE_LIMIT_INCR_LUA = `
local current = redis.call("INCR", KEYS[1])
local pttl = redis.call("PTTL", KEYS[1])
if current == 1 or pttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export type RateLimitTier = "general" | "mutation" | "sensitive";

function defaultTierForMethod(method: string): RateLimitTier {
  return MUTATING_METHODS.has(method.toUpperCase()) ? "mutation" : "general";
}

export interface CreateRateLimitFactoryOptions {
  redis: Redis;
  config?: ApiRateLimitConfig;
}

interface RateLimitRedis extends Redis {
  apiRateLimitIncr?: (key: string, windowMs: string) => Promise<[number | string, number | string]>;
}

/**
 * Builds a rate-limit middleware factory backed by atomic Redis Lua fixed-window counters.
 * Routes declare sensitive-tier overrides declaratively via `runtime.protect({ rateTier: "sensitive" })`
 * rather than relying on detached path regexes.
 */
export function createRateLimitFactory(
  options: CreateRateLimitFactoryOptions,
): (tierOverride?: RateLimitTier) => MiddlewareHandler<AppBindings> {
  const enabled = options.config?.enabled ?? true;
  const tiers: Record<RateLimitTier, RateLimitTierRule> = {
    general: options.config?.general ?? DEFAULT_RATE_LIMITS.general,
    mutation: options.config?.mutation ?? DEFAULT_RATE_LIMITS.mutation,
    sensitive: options.config?.sensitive ?? DEFAULT_RATE_LIMITS.sensitive,
  };

  const cmdRedis = options.redis as RateLimitRedis;
  if (
    typeof options.redis.defineCommand === "function" &&
    typeof cmdRedis.apiRateLimitIncr !== "function"
  ) {
    options.redis.defineCommand("apiRateLimitIncr", {
      numberOfKeys: 1,
      lua: RATE_LIMIT_INCR_LUA,
    });
  }

  return (tierOverride?: RateLimitTier) =>
    createMiddleware<AppBindings>(async (c, next) => {
      if (!enabled) {
        await next();
        return undefined;
      }

      const tier = tierOverride ?? defaultTierForMethod(c.req.method);
      const rule = tiers[tier];
      const windowMs = Math.max(1000, Math.floor(rule.windowMs));
      const max = Math.max(1, Math.floor(rule.max));

      const actorKey = resolveActorScopeKey(c);
      const redisKey = `${REDIS_KEY_PREFIXES.rateLimit}${tier}:${actorKey}`;

      let current = 1;
      let pttl = windowMs;

      try {
        const raw =
          typeof cmdRedis.apiRateLimitIncr === "function"
            ? await cmdRedis.apiRateLimitIncr(redisKey, String(windowMs))
            : ((await options.redis.eval(RATE_LIMIT_INCR_LUA, 1, redisKey, String(windowMs))) as [
                number | string,
                number | string,
              ]);
        current = Number(raw[0]);
        pttl = Math.max(0, Number(raw[1]));
      } catch (error) {
        // Fail open on transient Redis error while logging high-priority alert so API remains available.
        console.error("[rate-limit] Redis evaluation failed; failing open", {
          tier,
          actorKey,
          error: error instanceof Error ? error.message : String(error),
        });
        await next();
        return undefined;
      }

      const remaining = Math.max(0, max - current);
      const resetSeconds = Math.max(1, Math.ceil(pttl / 1000));

      c.header("RateLimit-Limit", String(max));
      c.header("RateLimit-Remaining", String(remaining));
      c.header("RateLimit-Reset", String(resetSeconds));

      if (current > max) {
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

      await next();
      return undefined;
    });
}
