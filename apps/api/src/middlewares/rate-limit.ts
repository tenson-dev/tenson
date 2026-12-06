import { DEFAULT_TRUSTED_PROXIES, extractClientIp } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { Redis } from "ioredis";

import type { AppBindings } from "../lib/openapi";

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

const SENSITIVE_PATH_PATTERNS = [
  /^\/api\/users\/[^/]+\/reset-password$/,
  /^\/api\/users\/[^/]+\/impersonate$/,
  /^\/api\/users\/[^/]+\/phone$/,
  /^\/api\/sessions\/stop-impersonating$/,
];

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

export function classifyRateLimitTier(method: string, path: string): RateLimitTier {
  if (SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(path))) {
    return "sensitive";
  }
  if (MUTATING_METHODS.has(method.toUpperCase())) {
    return "mutation";
  }
  return "general";
}

export interface CreateRateLimitMiddlewareOptions {
  redis: Redis;
  config?: ApiRateLimitConfig;
  trustedProxies?: string[];
}

export function createRateLimitMiddleware(
  options: CreateRateLimitMiddlewareOptions,
): MiddlewareHandler<AppBindings> {
  const enabled = options.config?.enabled ?? true;
  const tiers: Record<RateLimitTier, RateLimitTierRule> = {
    general: options.config?.general ?? DEFAULT_RATE_LIMITS.general,
    mutation: options.config?.mutation ?? DEFAULT_RATE_LIMITS.mutation,
    sensitive: options.config?.sensitive ?? DEFAULT_RATE_LIMITS.sensitive,
  };
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];

  return createMiddleware<AppBindings>(async (c, next) => {
    if (!enabled) {
      await next();
      return undefined;
    }

    const tier = classifyRateLimitTier(c.req.method, c.req.path);
    const rule = tiers[tier];
    const windowMs = Math.max(1000, Math.floor(rule.windowMs));
    const max = Math.max(1, Math.floor(rule.max));

    const auth = c.get("auth");
    const ip = extractClientIp(c.req.raw.headers, trustedProxies) ?? "unknown";
    const actorKey = auth?.userId ? `u:${auth.userId}` : `ip:${ip}`;
    const redisKey = `rl:${tier}:${actorKey}`;

    let current = 1;
    let pttl = windowMs;

    try {
      const raw = (await options.redis.eval(
        RATE_LIMIT_INCR_LUA,
        1,
        redisKey,
        String(windowMs),
      )) as [number | string, number | string];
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
