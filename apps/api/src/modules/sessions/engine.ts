import { AsyncLocalStorage } from "node:async_hooks";

import { runWithTransaction } from "@better-auth/core/context";
import { type Database, schema } from "@workspace/db";
import { DEFAULT_REGIONAL_PREFERENCES, type RegionalPreferences } from "@workspace/shared/i18n";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware } from "better-auth/api";
import { admin } from "better-auth/plugins/admin";
import { adminAc } from "better-auth/plugins/admin/access";
import { username } from "better-auth/plugins/username";
import type { Redis } from "ioredis";

import { DEFAULT_TRUSTED_PROXIES, findInvalidTrustedProxyCidrs } from "../../lib/client-ip";
import { AUTH_REVOKED_SESSION_PREFIX, REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";

export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;

export const passwordResetPreferences = new AsyncLocalStorage<RegionalPreferences>();

export interface PasswordRecoveryOptions {
  sendResetLink: (input: {
    userId: string;
    email: string;
    token: string;
    preferences: RegionalPreferences;
  }) => Promise<void>;
  onPasswordReset: (userId: string) => Promise<void>;
}

interface CreateAuthOptions {
  db: Database;
  redis: Redis;
  secret: string;
  baseURL: string;
  trustedOrigins?: string[];
  trustedProxies?: string[];
  passwordRecovery?: PasswordRecoveryOptions;
}

const SESSION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

const INCREMENT_WITH_TTL = `
local current = redis.call("INCR", KEYS[1])
if current == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

const SET_UNLESS_SESSION_REVOKED = `
if redis.call("EXISTS", KEYS[2]) == 1 then return end
if ARGV[2] ~= "" then
  return redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
end
return redis.call("SET", KEYS[1], ARGV[1])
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
      await redis.eval(
        SET_UNLESS_SESSION_REVOKED,
        2,
        `${prefix}${key}`,
        `${AUTH_REVOKED_SESSION_PREFIX}${key}`,
        value,
        ttl !== undefined && ttl > 0 ? String(Math.ceil(ttl)) : "",
      );
    },
    delete: async (key: string): Promise<void> => {
      await redis.del(`${prefix}${key}`);
    },
  };
}

export async function invalidateRevokedSessionCache(redis: Redis, tokens: readonly string[]) {
  if (tokens.length === 0) return;
  // Mark the tokens before deletion so an in-flight refresh cannot restore a revoked Session.
  const transaction = redis.multi();
  for (const token of tokens) {
    transaction.set(`${AUTH_REVOKED_SESSION_PREFIX}${token}`, "1", "EX", SESSION_LIFETIME_SECONDS);
  }
  transaction.del(...tokens.map((token) => `${REDIS_KEY_PREFIXES.auth}${token}`));
  const results = await transaction.exec();
  const error = results?.find(([commandError]) => commandError)?.[0];
  if (error) throw error;
}

const authDrizzleConfig = {
  provider: "pg",
  transaction: true,
  schema: {
    user: schema.user,
    session: schema.session,
    account: schema.account,
    verification: schema.verification,
  },
} as const;

export function createAuth(options: CreateAuthOptions) {
  const trustedProxies = options.trustedProxies ?? [...DEFAULT_TRUSTED_PROXIES];
  const invalidCidrs = findInvalidTrustedProxyCidrs(trustedProxies);
  if (invalidCidrs.length > 0) {
    throw new Error(`Invalid TRUSTED_PROXIES CIDR entries: ${invalidCidrs.join(", ")}`);
  }

  const { passwordRecovery } = options;
  return betterAuth({
    appName: "TanStack Admin",
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins: options.trustedOrigins ?? [options.baseURL],
    database: drizzleAdapter(options.db, authDrizzleConfig),
    secondaryStorage: createRedisSecondaryStorage(options.redis),
    // Store hashed identifiers in PostgreSQL so consuming a reset credential can roll back.
    verification: { storeIdentifier: "hashed", storeInDatabase: true },
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
      storeSessionInDatabase: true,
      cookieCache: {
        enabled: false,
      },
    },
    rateLimit: { enabled: false },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      ...(passwordRecovery && {
        resetPasswordTokenExpiresIn: PASSWORD_RESET_TTL_SECONDS,
        revokeSessionsOnPasswordReset: true,
        async sendResetPassword({ user, token }) {
          if ("banned" in user && user.banned) return;
          await passwordRecovery.sendResetLink({
            userId: user.id,
            email: user.email,
            token,
            preferences: passwordResetPreferences.getStore() ?? DEFAULT_REGIONAL_PREFERENCES,
          });
        },
        onPasswordReset: ({ user }) => passwordRecovery.onPasswordReset(user.id),
      }),
    },
    user: {
      additionalFields: {
        locale: {
          type: "string",
          required: false,
          input: false,
        },
        timezone: {
          type: "string",
          required: false,
          input: false,
        },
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
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/change-password") {
          // Hono refreshes the Session before the password transaction locks its row.
          return { context: { query: { ...ctx.query, disableRefresh: true } } };
        }
      }),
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

type AuthDbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function withAuthTransaction<T>(
  auth: AuthInstance,
  db: Database,
  work: (tx: AuthDbTransaction) => Promise<T>,
): Promise<T> {
  const { adapter } = await auth.$context;
  let transaction: AuthDbTransaction | undefined;
  // Better Auth's credential write and the application's Session deletes share this transaction.
  return runWithTransaction(
    {
      ...adapter,
      transaction: (execute) =>
        db.transaction((tx) => {
          transaction = tx;
          return execute(drizzleAdapter(tx, authDrizzleConfig)(auth.options));
        }),
    },
    () => {
      if (!transaction) throw new Error("Expected a new Better Auth transaction");
      return work(transaction);
    },
  );
}
