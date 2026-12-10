import { type Database, schema } from "@workspace/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin } from "better-auth/plugins/admin";
import { adminAc } from "better-auth/plugins/admin/access";
import { username } from "better-auth/plugins/username";
import type { Redis } from "ioredis";

import { DEFAULT_TRUSTED_PROXIES, findInvalidTrustedProxyCidrs } from "../../lib/client-ip";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";

interface CreateAuthOptions {
  db: Database;
  redis: Redis;
  secret: string;
  baseURL: string;
  trustedOrigins?: string[];
  trustedProxies?: string[];
}

const INCREMENT_WITH_TTL = `
local current = redis.call("INCR", KEYS[1])
if current == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

function createRedisSecondaryStorage(redis: Redis) {
  const prefix = REDIS_KEY_PREFIXES.auth;
  return {
    get: (key: string) => redis.get(`${prefix}${key}`),
    getAndDelete: (key: string) => redis.getdel(`${prefix}${key}`),
    // Better Auth requires this storage operation even with its rate limiter disabled.
    increment: async (key: string, ttl: number): Promise<number> =>
      Number(
        await redis.eval(INCREMENT_WITH_TTL, 1, `${prefix}${key}`, Math.max(1, Math.ceil(ttl))),
      ),
    set: async (key: string, value: string, ttl?: number): Promise<void> => {
      const fullKey = `${prefix}${key}`;
      if (ttl !== undefined && ttl > 0) {
        await redis.set(fullKey, value, "EX", Math.max(1, Math.ceil(ttl)));
      } else {
        await redis.set(fullKey, value);
      }
    },
    delete: async (key: string): Promise<void> => {
      await redis.del(`${prefix}${key}`);
    },
  };
}

export function createAuth(options: CreateAuthOptions) {
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
  if (invalidCidrs.length > 0) {
    throw new Error(`Invalid TRUSTED_PROXIES CIDR entries: ${invalidCidrs.join(", ")}`);
  }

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
    rateLimit: { enabled: false },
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
    plugins: [
      username(),
      admin({
        defaultRole: "user",
        adminRoles: ["admin"],
        // Hono guards interactive administration with the application Permission and Data Scope rules.
        roles: {
          admin: adminAc,
          user: adminAc,
        },
      }),
    ],
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
