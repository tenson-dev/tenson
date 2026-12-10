import { runWithTransaction } from "@better-auth/core/context";
import { type Database, schema } from "@workspace/db";
import { betterAuth, getCurrentAdapter } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { hashPassword } from "better-auth/crypto";
import { parseSessionOutput, parseUserOutput } from "better-auth/db";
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

export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;

export interface PasswordRecoveryOptions {
  sendResetLink: (input: { userId: string; email: string; token: string }) => Promise<void>;
  onPasswordReset: (userId: string) => Promise<void>;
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
  passwordRecovery?: PasswordRecoveryOptions;
}

export const REDIS_AUTH_PREFIX = "ba:";
const REVOKED_SESSION_KEY_PREFIX = `${REDIS_AUTH_PREFIX}revoked-session:`;
const SESSION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const SIGN_IN_PATHS = new Set(["/sign-in/username", "/sign-in/email"]);
const PRIVATE_USER_PATHS = new Set([
  "/update-user",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/change-password",
  "/reset-password",
]);

const FIXED_WINDOW_INCR_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 or redis.call("TTL", KEYS[1]) == -1 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return current
`;

const AUTH_CACHE_SET_LUA = `
if redis.call("EXISTS", KEYS[2]) == 1 then return end
if ARGV[2] ~= "" then
  return redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[2])
end
return redis.call("SET", KEYS[1], ARGV[1])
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
      await redis.eval(
        AUTH_CACHE_SET_LUA,
        2,
        `${REDIS_AUTH_PREFIX}${key}`,
        `${REVOKED_SESSION_KEY_PREFIX}${key}`,
        value,
        ttl !== undefined && ttl > 0 ? String(Math.ceil(ttl)) : "",
      );
    },
    delete: async (key: string): Promise<void> => {
      await redis.del(`${REDIS_AUTH_PREFIX}${key}`);
    },
  };
}

export async function invalidateRevokedSessionCache(redis: Redis, tokens: readonly string[]) {
  if (tokens.length === 0) return;
  // Fence in-flight Better Auth refreshes before dropping the cached Sessions.
  const transaction = redis.multi();
  for (const token of tokens) {
    transaction.set(`${REVOKED_SESSION_KEY_PREFIX}${token}`, "1", "EX", SESSION_LIFETIME_SECONDS);
  }
  transaction.del(...tokens.map((token) => `${REDIS_AUTH_PREFIX}${token}`));
  const results = await transaction.exec();
  const error = results?.find(([commandError]) => commandError)?.[0];
  if (error) throw error;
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
        endpoints: ["/sign-in/username", "/sign-in/email", "/request-password-reset"],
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

  const captchaPlugins = createCaptchaPlugins(options.captcha);
  const passwordRecovery = options.passwordRecovery;

  return betterAuth({
    appName: "TanStack Admin",
    baseURL: options.baseURL,
    secret: options.secret,
    trustedOrigins: options.trustedOrigins ?? [options.baseURL],
    disabledPaths: ["/is-username-available"],
    database: drizzleAdapter(options.db, authDrizzleConfig),
    secondaryStorage: createRedisSecondaryStorage(options.redis),
    verification: { storeIdentifier: "hashed", storeInDatabase: true },
    session: {
      expiresIn: SESSION_LIFETIME_SECONDS,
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
        "/request-password-reset": { window: 60, max: 5 },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      ...(passwordRecovery
        ? {
            resetPasswordTokenExpiresIn: PASSWORD_RESET_TTL_SECONDS,
            revokeSessionsOnPasswordReset: true,
            async sendResetPassword({
              user,
              token,
            }: {
              user: { id: string; email: string };
              token: string;
            }) {
              if ("banned" in user && user.banned) return;
              await passwordRecovery.sendResetLink({ userId: user.id, email: user.email, token });
            },
            onPasswordReset: ({ user }: { user: { id: string } }) =>
              passwordRecovery.onPasswordReset(user.id),
          }
        : {}),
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
            // Impersonation sessions are admin-initiated rather than credential logins.
            if ("impersonatedBy" in session && session.impersonatedBy) {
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
        // Self-service writes and Session listings require the business API's guards and Audit Log.
        if (ctx.request && PRIVATE_USER_PATHS.has(ctx.path)) {
          throw new APIError("FORBIDDEN", { message: "Use the corresponding application API" });
        }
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
        if (ctx.path === "/change-password") {
          // API admission handles Session refresh before the credential transaction starts.
          return { context: { query: { ...ctx.query, disableRefresh: true } } };
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/get-session") {
          const current = ctx.context.session;
          if (!current || !ctx.context.returned || ctx.context.returned instanceof APIError) return;

          // Redis may still hold a revoked Session or an older snapshot of the User.
          const adapter = await getCurrentAdapter(ctx.context.adapter);
          const stored = await adapter.findOne<
            typeof schema.session.$inferSelect & { user: typeof schema.user.$inferSelect | null }
          >({
            model: "session",
            where: [
              { field: "id", value: current.session.id },
              { field: "expiresAt", operator: "gt", value: new Date() },
            ],
            join: { user: true },
          });
          if (!stored?.user) {
            deleteSessionCookie(ctx);
            return ctx.json(null);
          }
          const { user, ...session } = stored;
          return ctx.json({
            session: parseSessionOutput(ctx.context.options, session),
            user: parseUserOutput(ctx.context.options, user),
          });
        }

        if (!SIGN_IN_PATHS.has(ctx.path)) {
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

type AuthDbTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function withAuthTransaction<T>(
  auth: AuthInstance,
  db: Database,
  work: (tx: AuthDbTransaction) => Promise<T>,
): Promise<T> {
  const { adapter } = await auth.$context;
  let transaction: AuthDbTransaction | undefined;
  // Native Better Auth writes join the same transaction as business Session changes.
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
