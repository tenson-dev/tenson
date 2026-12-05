import { type Database, schema } from "@workspace/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { admin } from "better-auth/plugins/admin";
import { adminAc } from "better-auth/plugins/admin/access";
import { username } from "better-auth/plugins/username";
import type { Redis } from "ioredis";

export interface CreateAuthOptions {
  db: Database;
  redis: Redis;
  secret: string;
  baseURL: string;
  trustedOrigins?: string[];
}

const REDIS_AUTH_PREFIX = "ba:";

const FIXED_WINDOW_INCR_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

function createRedisSecondaryStorage(redis: Redis) {
  return {
    get: async (key: string): Promise<string | null> => {
      return redis.get(`${REDIS_AUTH_PREFIX}${key}`);
    },
    getAndDelete: async (key: string): Promise<string | null> => {
      return redis.getdel(`${REDIS_AUTH_PREFIX}${key}`);
    },
    increment: async (key: string, ttl: number): Promise<number> => {
      const result = await redis.eval(
        FIXED_WINDOW_INCR_LUA,
        1,
        `${REDIS_AUTH_PREFIX}${key}`,
        String(Math.max(1, Math.ceil(ttl))),
      );
      return Number(result);
    },
    set: async (key: string, value: string, ttl?: number): Promise<void> => {
      const fullKey = `${REDIS_AUTH_PREFIX}${key}`;
      if (ttl && ttl > 0) {
        await redis.set(fullKey, value, "EX", ttl);
      } else {
        await redis.set(fullKey, value);
      }
    },
    delete: async (key: string): Promise<void> => {
      await redis.del(`${REDIS_AUTH_PREFIX}${key}`);
    },
  };
}

export function createAuth(options: CreateAuthOptions) {
  return betterAuth({
    appName: "TanStack Admin",
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins: options.trustedOrigins ?? [options.baseURL],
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
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["x-forwarded-for", "x-real-ip"],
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
    ],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
export type AuthSessionPayload = AuthInstance["$Infer"]["Session"];
