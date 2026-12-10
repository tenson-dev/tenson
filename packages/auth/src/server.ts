import { type Database, schema } from "@workspace/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { admin } from "better-auth/plugins/admin";
import { adminAc } from "better-auth/plugins/admin/access";
import { captcha } from "better-auth/plugins/captcha";
import { username } from "better-auth/plugins/username";
import type { Redis } from "ioredis";

import {
  DEFAULT_TRUSTED_PROXIES,
  extractClientIp,
  findInvalidTrustedProxyCidrs,
} from "./client-ip";

export {
  APIError,
  DEFAULT_TRUSTED_PROXIES,
  extractClientIp,
  findInvalidTrustedProxyCidrs,
  hashPassword,
};

export type CaptchaConfig =
  | {
      provider: "cloudflare-turnstile";
      secretKey: string;
      siteVerifyURLOverride?: string;
    }
  | {
      provider: "altcha";
      hmacKey: string;
    };

export interface AuthRateLimitOptions {
  enabled?: boolean;
  window?: number;
  max?: number;
  signInWindow?: number;
  signInMax?: number;
}

export interface CreateAuthOptions {
  db: Database;
  redis: Redis;
  secret: string;
  baseURL: string;
  trustedOrigins?: string[];
  trustedProxies?: string[];
  rateLimit?: AuthRateLimitOptions;
  captcha?: CaptchaConfig | null;
}

export const REDIS_AUTH_PREFIX = "ba:";
const SIGN_IN_PATHS = new Set(["/sign-in/username", "/sign-in/email"]);

const FIXED_WINDOW_INCR_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

interface AuthRedisWithCommands extends Redis {
  baFixedWindowIncr?: (key: string, ttlSeconds: string) => Promise<number | string>;
}

function createRedisSecondaryStorage(redis: Redis) {
  const cmdRedis = redis as AuthRedisWithCommands;
  if (
    typeof redis.defineCommand === "function" &&
    typeof cmdRedis.baFixedWindowIncr !== "function"
  ) {
    redis.defineCommand("baFixedWindowIncr", {
      numberOfKeys: 1,
      lua: FIXED_WINDOW_INCR_LUA,
    });
  }

  return {
    get: async (key: string): Promise<string | null> => {
      return redis.get(`${REDIS_AUTH_PREFIX}${key}`);
    },
    getAndDelete: async (key: string): Promise<string | null> => {
      return redis.getdel(`${REDIS_AUTH_PREFIX}${key}`);
    },
    increment: async (key: string, ttl: number): Promise<number> => {
      const fullKey = `${REDIS_AUTH_PREFIX}${key}`;
      const ttlSeconds = String(Math.max(1, Math.ceil(ttl)));
      const result =
        typeof cmdRedis.baFixedWindowIncr === "function"
          ? await cmdRedis.baFixedWindowIncr(fullKey, ttlSeconds)
          : await redis.eval(FIXED_WINDOW_INCR_LUA, 1, fullKey, ttlSeconds);
      return Number(result);
    },
    set: async (key: string, value: string, ttl?: number): Promise<void> => {
      const fullKey = `${REDIS_AUTH_PREFIX}${key}`;
      if (ttl !== undefined && ttl > 0) {
        await redis.set(fullKey, value, "EX", Math.max(1, Math.ceil(ttl)));
      } else {
        await redis.set(fullKey, value);
      }
    },
    delete: async (key: string): Promise<void> => {
      await redis.del(`${REDIS_AUTH_PREFIX}${key}`);
    },
  };
}

function readStringField(body: unknown, key: string): string | null {
  if (!body || typeof body !== "object") return null;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function formatFailureReason(returned: unknown): string | null {
  if (returned instanceof APIError) {
    const body = returned.body as { code?: unknown; message?: unknown } | undefined;
    const code = typeof body?.code === "string" ? body.code : null;
    const message =
      typeof body?.message === "string" ? body.message : returned.message || returned.status;
    return code ? `${code}: ${message}` : String(message);
  }
  return null;
}

function createCaptchaPlugins(config: CaptchaConfig | null | undefined) {
  if (!config) return [];

  if (config.provider === "cloudflare-turnstile") {
    const secretKey = config.secretKey.trim();
    if (!secretKey) return [];
    return [
      captcha({
        provider: "cloudflare-turnstile",
        secretKey,
        endpoints: ["/sign-in/username", "/sign-in/email"],
        ...(config.siteVerifyURLOverride
          ? { siteVerifyURLOverride: config.siteVerifyURLOverride }
          : {}),
      }),
    ];
  }

  // Reserved configuration slot for intranet self-hosted ALTCHA challenge verification.
  if (config.provider === "altcha") {
    throw new Error(
      "ALTCHA captcha provider slot is reserved for intranet self-hosted deployments; register an ALTCHA verifier before enabling.",
    );
  }

  return [];
}

export function createAuth(options: CreateAuthOptions) {
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
  if (invalidCidrs.length > 0) {
    throw new Error(`Invalid TRUSTED_PROXIES CIDR entries: ${invalidCidrs.join(", ")}`);
  }

  const captchaPlugins = createCaptchaPlugins(options.captcha);

  return betterAuth({
    appName: "TanStack Admin",
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins: options.trustedOrigins ?? [options.baseURL],
    disabledPaths: ["/is-username-available"],
    database: drizzleAdapter(options.db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
      },
    }),
    secondaryStorage: createRedisSecondaryStorage(options.redis),
    session: {
      storeSessionInDatabase: true,
      cookieCache: {
        enabled: false,
      },
    },
    rateLimit: {
      enabled: options.rateLimit?.enabled ?? true,
      storage: "secondary-storage",
      window: options.rateLimit?.window ?? 60,
      max: options.rateLimit?.max ?? 100,
      customRules: {
        "/sign-in/*": {
          window: options.rateLimit?.signInWindow ?? 60,
          max: options.rateLimit?.signInMax ?? 10,
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
    },
    user: {
      additionalFields: {
        deptId: {
          type: "number",
          required: false,
          input: false,
        },
        createdBy: {
          type: "string",
          required: false,
          input: false,
        },
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
        trustedProxies,
      },
    },
    databaseHooks: {
      session: {
        create: {
          after: async (session, ctx) => {
            // OpenAPI credential calls own their Login Logs. Keep this hook on legacy HTTP only.
            if (!ctx?.request || ("impersonatedBy" in session && session.impersonatedBy)) {
              return;
            }

            try {
              const headers = ctx?.headers ?? ctx?.request?.headers;
              const ip = extractClientIp(headers, trustedProxies) ?? (session.ipAddress || null);
              const userAgent = headers?.get("user-agent") ?? (session.userAgent || null);

              const foundUser = await ctx?.context.internalAdapter.findUserById(session.userId);
              const usernameValue =
                (foundUser && "username" in foundUser && typeof foundUser.username === "string"
                  ? foundUser.username
                  : null) ??
                foundUser?.email ??
                readStringField(ctx?.body, "username") ??
                readStringField(ctx?.body, "email") ??
                session.userId;

              await options.db.insert(schema.sysLoginLogs).values({
                username: usernameValue,
                userId: session.userId,
                status: "success",
                failReason: null,
                ip,
                userAgent,
              });
            } catch (error) {
              ctx?.context.logger.error("Failed to record successful Login Log", error);
            }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Defense-in-depth: block all external HTTP requests targeting Better Auth admin endpoints.
        // In-process server calls via auth.api.* do not carry ctx.request and are gated by apps/api RBAC.
        if (ctx.request && (ctx.path === "/admin" || ctx.path.startsWith("/admin/"))) {
          throw new APIError("FORBIDDEN", {
            message: "Direct access to Better Auth admin endpoints is forbidden",
          });
        }
        // Public self-signup is disabled; block unauthenticated username enumeration.
        if (ctx.request && ctx.path === "/is-username-available") {
          throw new APIError("FORBIDDEN", {
            message: "Username availability lookup is disabled",
          });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!ctx.request || !SIGN_IN_PATHS.has(ctx.path)) {
          return;
        }

        const failReason = formatFailureReason(ctx.context.returned);
        if (!failReason) {
          return;
        }

        try {
          // Branch strictly on route path so a request body cannot forge cross-field identifiers.
          const isUsernameSignIn = ctx.path === "/sign-in/username";
          const identifier = isUsernameSignIn
            ? (readStringField(ctx.body, "username") ?? "unknown")
            : (readStringField(ctx.body, "email") ?? "unknown");

          let matchedUserId: string | null = null;
          if (isUsernameSignIn && identifier !== "unknown") {
            const found = await ctx.context.adapter.findOne<{ id: string }>({
              model: "user",
              where: [{ field: "username", value: identifier.toLowerCase() }],
            });
            matchedUserId = found?.id ?? null;
          } else if (!isUsernameSignIn && identifier !== "unknown") {
            const found = await ctx.context.internalAdapter.findUserByEmail(
              identifier.toLowerCase(),
            );
            matchedUserId = found?.user.id ?? null;
          }

          const headers = ctx.headers ?? ctx.request?.headers;
          const ip = extractClientIp(headers, trustedProxies);
          const userAgent = headers?.get("user-agent") ?? null;

          await options.db.insert(schema.sysLoginLogs).values({
            username: identifier,
            userId: matchedUserId,
            status: "failure",
            failReason,
            ip,
            userAgent,
          });
        } catch (error) {
          ctx.context.logger.error("Failed to record failed Login Log", error);
        }
      }),
    },
    plugins: [
      username(),
      admin({
        defaultRole: "user",
        adminRoles: ["admin"],
        // Custom RBAC in apps/api is the sole authority for admin operations; external /admin/* HTTP is blocked.
        roles: {
          admin: adminAc,
          user: adminAc,
        },
      }),
      ...captchaPlugins,
    ],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
export type AuthSessionPayload = AuthInstance["$Infer"]["Session"];
