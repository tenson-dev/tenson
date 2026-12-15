import { type Database, schema } from "@workspace/db";
import { createNewPasswordSchema, ERROR_CODES, USER_PASSWORD_MAX_LENGTH } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { and, eq, gt, isNull, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../lib/errors";
import { logger } from "../../lib/observability";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DatabaseTransaction } from "../authz/service";
import type { SettingsReader } from "../settings/reader";
import type { LoginLockout } from "./login-lockout";
import { evaluateMfaPolicy, getUserMfaSummary, isMfaSetupRequired } from "./mfa-policy";
import type { MfaMethod } from "./mfa-schema";
import { hashPassword, needsPasswordRehash, verifyPassword } from "./password";
import {
  passwordChangeRequired,
  passwordLifecycle,
  passwordMatchesHistory,
  validatePasswordForWrite,
  writeChangedPassword,
} from "./password-policy";
import { preparePasswordReset, type PasswordResetDelivery } from "./reset-mail";
import { toCurrentSessionDto } from "./schema";
import {
  activeSession,
  cookieMaxAge,
  type createSessionCookie,
  deleteSessions,
  hashToken,
  insertSession,
  regularSessionExpiry,
  regularSessionRenewalCutoff,
  type RevocableSession,
  sessionsRelatedTo,
  sessionUser,
} from "./store";

interface LoginAttempt {
  username: string;
  ip: string | null;
  userAgent: string | null;
}

const users = schema.sysUsers;
const sessions = schema.sysSessions;
const resetTokens = schema.sysPasswordResetTokens;
const operator = alias(users, "impersonating_operator");
const impersonation = alias(sessions, "active_impersonation");
export class LoginLockedError extends DomainError {
  constructor(readonly retryAfter: number) {
    super(429, ERROR_CODES.RATE_LIMITED, "errors.rateLimited");
  }
}

const invalidCredentials = "INVALID_USERNAME_OR_PASSWORD";
const bannedUser = "BANNED_USER";
type CredentialFailure = typeof bannedUser | typeof invalidCredentials;

export function createSessionAuthentication(options: {
  db: Database;
  authSecret: string;
  cookie: ReturnType<typeof createSessionCookie>;
  enqueuePasswordReset: (request: PasswordResetDelivery) => Promise<void>;
  settings: SettingsReader;
  loginLockout: LoginLockout;
  publishPasswordReset: (sessions: readonly RevocableSession[]) => Promise<void>;
  issueMfaLoginChallenge: (
    tx: DatabaseTransaction,
    input: { userId: string; ipAddress: string | null; userAgent: string | null },
  ) => Promise<{ setCookie: string }>;
  clearMfaLoginChallenge: (headers: Headers) => Promise<string[]>;
}) {
  const {
    db,
    authSecret,
    cookie,
    enqueuePasswordReset,
    settings,
    loginLockout,
    publishPasswordReset,
    issueMfaLoginChallenge,
    clearMfaLoginChallenge,
  } = options;

  async function recordSignInFailure(
    { username, ip, userAgent }: LoginAttempt,
    failReason: string,
  ) {
    const userId = db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          sql`lower(${users.username}) = ${username.trim().toLowerCase()}`,
          isNull(users.deletedAt),
        ),
      );
    await db.insert(schema.sysLoginLogs).values({
      username,
      userId: sql`(${userId})`,
      ip,
      userAgent,
      status: "failure",
      failReason,
    });
  }

  async function rejectSignIn(input: LoginAttempt, reason: CredentialFailure): Promise<never> {
    await recordSignInFailure(input, reason);
    if (reason === bannedUser) throw DomainError.forbidden("errors.userDisabled");
    throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.invalidCredentials");
  }

  async function checkLockout(input: LoginAttempt, result: "check" | "success") {
    const delay = await loginLockout.attempt(input.username, result);
    if (delay > 0) {
      await recordSignInFailure(input, "LOGIN_LOCKED");
      throw new LoginLockedError(Math.ceil(delay / 1000));
    }
  }

  async function renewSession(session: { id: string; createdAt: Date }, tokenHash: string) {
    const renewedAt = new Date();
    const expiresAt = regularSessionExpiry(renewedAt, session.createdAt);
    const scope = and(
      eq(sessions.id, session.id),
      eq(sessions.tokenHash, tokenHash),
      activeSession(),
      lte(sessions.expiresAt, regularSessionRenewalCutoff(renewedAt)),
      lt(sessions.expiresAt, expiresAt),
    );

    const refreshed = await db.transaction(async (tx) => {
      // Starting Impersonation locks the same parent. Check its children after obtaining
      // that lock to skip renewal if Impersonation started while the handler was pending.
      const [current] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(scope)
        .for("update");
      if (!current) return undefined;

      const activeImpersonation = tx
        .select({ id: impersonation.id })
        .from(impersonation)
        .where(
          and(eq(impersonation.impersonatorSessionId, current.id), activeSession(impersonation)),
        );
      const [updated] = await tx
        .update(sessions)
        .set({ updatedAt: renewedAt, expiresAt })
        .where(and(scope, notExists(activeImpersonation)))
        .returning({ expiresAt: sessions.expiresAt });
      return updated;
    });
    return refreshed?.expiresAt;
  }

  async function completePrimarySignIn(
    tx: DatabaseTransaction,
    user: { id: string; username: string; name: string; email: string; deptId: number | null },
    { ip, userAgent }: Pick<LoginAttempt, "ip" | "userAgent">,
  ) {
    const [{ policy }, mfaSummary] = await Promise.all([
      evaluateMfaPolicy(tx, settings, user.id),
      getUserMfaSummary(tx, user.id),
    ]);
    if (policy !== "off" && mfaSummary.enrolled) {
      const challenge = await issueMfaLoginChallenge(tx, {
        userId: user.id,
        ipAddress: ip,
        userAgent,
      });
      return {
        mfaRequired: true as const,
        methods: mfaSummary.methods as MfaMethod[],
        setCookie: challenge.setCookie,
      };
    }

    const delay = await loginLockout.attempt(user.username, "success");
    if (delay > 0) return Math.ceil(delay / 1000);

    const issued = await insertSession(tx, authSecret, {
      userId: user.id,
      ipAddress: ip,
      userAgent,
    });
    await tx.insert(schema.sysLoginLogs).values({
      username: user.username,
      userId: user.id,
      ip,
      userAgent,
      status: "success",
    });
    return { mfaRequired: false as const, user, issued };
  }

  return {
    recordSignInFailure,

    async signInWithIdentity(
      resolveUser: (
        tx: DatabaseTransaction,
      ) => Promise<Parameters<typeof completePrimarySignIn>[1]>,
      attempt: Pick<LoginAttempt, "ip" | "userAgent">,
    ) {
      const result = await db.transaction(async (tx) => {
        const user = await resolveUser(tx);
        const delay = await loginLockout.attempt(user.username, "check");
        return {
          username: user.username,
          signIn:
            delay > 0 ? Math.ceil(delay / 1000) : await completePrimarySignIn(tx, user, attempt),
        };
      });
      const { username, signIn } = result;
      if (typeof signIn === "number") {
        await recordSignInFailure({ ...attempt, username }, "LOGIN_LOCKED");
        throw new LoginLockedError(signIn);
      }
      if (signIn.mfaRequired)
        return { mfaRequired: true, setCookies: [cookie.clear(), signIn.setCookie] };
      return {
        mfaRequired: false,
        setCookies: [cookie.set(signIn.issued.token, cookieMaxAge(signIn.issued.expiresAt))],
      };
    },

    async readSession(headers: Headers) {
      const token = cookie.read(headers);
      if (!token) return { session: null, renew: undefined };

      const tokenHash = hashToken(authSecret, "session", token);
      const [record] = await db
        .select({
          session: {
            id: sessions.id,
            impersonatedBy: sessions.impersonatedBy,
            createdAt: sessions.createdAt,
            expiresAt: sessions.expiresAt,
          },
          user: {
            ...sessionUser,
            ...passwordLifecycle,
            banned: users.banned,
            deletedAt: users.deletedAt,
            locale: users.locale,
            timezone: users.timezone,
          },
          operatorBanned: operator.banned,
          operatorDeletedAt: operator.deletedAt,
          operatorPassword: {
            passwordHash: operator.passwordHash,
            mustChangePassword: operator.mustChangePassword,
            passwordChangedAt: operator.passwordChangedAt,
          },
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .leftJoin(operator, eq(operator.id, sessions.impersonatedBy))
        .where(and(eq(sessions.tokenHash, tokenHash), activeSession()));
      if (!record || record.user.deletedAt !== null) return { session: null, renew: undefined };

      const now = new Date();
      const [restricted, mfaSetupRequired] = await Promise.all([
        passwordChangeRequired(
          settings,
          record.user,
          ...(record.operatorPassword ? [record.operatorPassword] : []),
        ),
        isMfaSetupRequired(db, settings, [
          record.user.id,
          ...(record.session.impersonatedBy ? [record.session.impersonatedBy] : []),
        ]),
      ]);
      const renewalDue =
        !restricted &&
        !mfaSetupRequired &&
        !record.user.banned &&
        record.session.impersonatedBy === null &&
        record.session.expiresAt <= regularSessionRenewalCutoff(now) &&
        record.session.expiresAt < regularSessionExpiry(now, record.session.createdAt);

      const renew = renewalDue
        ? async () => {
            const expiresAt = await renewSession(record.session, tokenHash);
            return expiresAt ? cookie.set(token, cookieMaxAge(expiresAt)) : undefined;
          }
        : undefined;
      return {
        session: {
          authContext: toCurrentSessionDto(record),
          passwordChangeRequired: restricted,
          mfaSetupRequired,
          banned: record.user.banned,
          operatorBanned:
            record.session.impersonatedBy !== null &&
            (record.operatorBanned !== false || record.operatorDeletedAt !== null),
          preferences: { locale: record.user.locale, timezone: record.user.timezone },
        },
        renew,
      };
    },

    async signIn(input: LoginAttempt & { password: string }) {
      const { username, password } = input;
      if (password.length > USER_PASSWORD_MAX_LENGTH) {
        await recordSignInFailure(input, "PASSWORD_TOO_LONG");
        throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.credentialsFormat");
      }
      await checkLockout(input, "check");
      const [credential] = await db
        .select({
          id: users.id,
          passwordHash: users.passwordHash,
          passwordChangedAt: users.passwordChangedAt,
        })
        .from(users)
        .where(
          and(
            sql`lower(${users.username}) = ${username.trim().toLowerCase()}`,
            isNull(users.deletedAt),
          ),
        );
      if (
        !(await verifyPassword(password, credential?.passwordHash)) ||
        !credential?.passwordHash
      ) {
        await loginLockout.attempt(username, "failure");
        return rejectSignIn(input, invalidCredentials);
      }

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            user: sessionUser,
            passwordHash: users.passwordHash,
            passwordChangedAt: users.passwordChangedAt,
            banned: users.banned,
            deletedAt: users.deletedAt,
          })
          .from(users)
          .where(eq(users.id, credential.id))
          .for("update");
        // Verify against the same credential that existed before a concurrent change or reset.
        if (
          !locked ||
          locked.deletedAt !== null ||
          locked.passwordHash !== credential.passwordHash ||
          locked.passwordChangedAt.getTime() !== credential.passwordChangedAt.getTime()
        )
          return invalidCredentials;
        if (locked.banned) return bannedUser;

        return completePrimarySignIn(tx, locked.user, input);
      });
      if (typeof result === "number") {
        await recordSignInFailure(input, "LOGIN_LOCKED");
        throw new LoginLockedError(result);
      }
      if (typeof result === "string") return rejectSignIn(input, result);
      const verifiedHash = credential.passwordHash;
      if (needsPasswordRehash(verifiedHash)) {
        // Compare against the verified PHC so an in-flight upgrade cannot reverse a password change.
        void hashPassword(password, "interactive", verifiedHash)
          .then((passwordHash) =>
            db
              .update(users)
              .set({ passwordHash })
              .where(and(eq(users.id, credential.id), eq(users.passwordHash, verifiedHash))),
          )
          .catch(() => logger.warn({ userId: credential.id }, "Password hash upgrade failed"));
      }
      if (result.mfaRequired) {
        return {
          mfaRequired: true as const,
          methods: result.methods,
          setCookies: [result.setCookie],
        };
      }
      return {
        mfaRequired: false as const,
        user: result.user,
        setCookies: [cookie.set(result.issued.token, cookieMaxAge(result.issued.expiresAt))],
      };
    },

    async signOut(headers: Headers) {
      const token = cookie.read(headers);
      if (token) {
        try {
          const tokenHash = hashToken(authSecret, "session", token);
          const scope = and(eq(sessions.tokenHash, tokenHash), activeSession());
          const [candidate] = await db
            .select({ id: sessions.id, userId: sessions.userId })
            .from(sessions)
            .where(scope);
          if (candidate) {
            await db.transaction(async (tx) => {
              await tx
                .select({ id: users.id })
                .from(users)
                .where(eq(users.id, candidate.userId))
                .for("update");
              await tx.delete(sessions).where(and(scope, eq(sessions.id, candidate.id)));
            });
          }
        } catch (error) {
          throw new DomainError(
            503,
            ERROR_CODES.SERVICE_UNAVAILABLE,
            "errors.signOutFailed",
            undefined,
            { cause: error },
          );
        }
      }
      const clearedMfaCookies = await clearMfaLoginChallenge(headers).catch(() => []);
      return { setCookies: [cookie.clear(), ...clearedMfaCookies] };
    },

    async requestPasswordReset(email: string, preferences: RegionalPreferences) {
      const request = await preparePasswordReset(db, authSecret, email, preferences);
      if (request) {
        try {
          await enqueuePasswordReset(request);
        } catch (error) {
          // Even when Redis cannot confirm enqueueing, the previous delivered
          // link survives. Use the same public response for an unknown email.
          logger.error(
            { deliveryId: request.id, userId: request.userId, err: error },
            "Password reset enqueue failed",
          );
        }
      }
      await recordCommittedAuditDiff({ meta: { accepted: true } });
    },

    async resetPassword(input: { token: string; newPassword: string }) {
      await validatePasswordForWrite(settings, input.newPassword, createNewPasswordSchema);
      const tokenHash = hashToken(authSecret, "password-reset", input.token);
      const matchingToken = and(
        eq(resetTokens.tokenHash, tokenHash),
        gt(resetTokens.expiresAt, sql`clock_timestamp()`),
      );
      const [candidate] = await db
        .select({ userId: resetTokens.userId })
        .from(resetTokens)
        .where(matchingToken);
      if (!candidate) throw DomainError.badRequest("errors.resetTokenInvalid");

      const [credential] = await db
        .select({ username: users.username, passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, candidate.userId));
      if (!credential?.passwordHash) throw DomainError.badRequest("errors.resetTokenInvalid");
      if (
        await passwordMatchesHistory(
          db,
          settings,
          candidate.userId,
          credential.passwordHash,
          input.newPassword,
        )
      ) {
        throw DomainError.badRequest("errors.passwordReused");
      }
      const passwordHash = await hashPassword(input.newPassword);
      const revoked = await db.transaction(async (tx) => {
        // Both issuance and consumption lock User before touching the reset token rows.
        const [user] = await tx
          .select({
            banned: users.banned,
            deletedAt: users.deletedAt,
            passwordHash: users.passwordHash,
          })
          .from(users)
          .where(eq(users.id, candidate.userId))
          .for("update");
        if (
          !user ||
          user.banned ||
          user.deletedAt !== null ||
          user.passwordHash === null ||
          user.passwordHash !== credential.passwordHash
        )
          throw DomainError.badRequest("errors.resetTokenInvalid");

        const [used] = await tx
          .delete(resetTokens)
          .where(and(matchingToken, eq(resetTokens.userId, candidate.userId)))
          .returning({ userId: resetTokens.userId });
        if (!used) throw DomainError.badRequest("errors.resetTokenInvalid");

        await writeChangedPassword(tx, {
          userId: used.userId,
          currentHash: user.passwordHash,
          passwordHash,
          mustChangePassword: false,
        });
        return deleteSessions(tx, sessionsRelatedTo(used.userId));
      });
      await recordCommittedAuditDiff({
        verifiedUserId: candidate.userId,
        meta: { allSessionsRevoked: true },
      });
      await Promise.all([loginLockout.unlock(credential.username), publishPasswordReset(revoked)]);
    },
  };
}
