import { randomUUID } from "node:crypto";

import { type Database, schema } from "@workspace/db";
import { createNewPasswordSchema, ERROR_CODES, USER_PASSWORD_MAX_LENGTH } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { siteNameSetting } from "@workspace/shared/settings";
import { and, eq, gt, isNull, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { DomainError } from "../../lib/errors";
import { createApiFormatter, createApiTranslator } from "../../lib/i18n";
import type { MailNotificationAdapter } from "../../lib/mail";
import { logger } from "../../lib/observability";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import type { SettingsReader } from "../settings/reader";
import { hashPassword, verifyPassword } from "./password";
import { validatePasswordForWrite } from "./password-policy";
import { toCurrentSessionDto } from "./schema";
import {
  activeSession,
  cookieMaxAge,
  type createSessionCookie,
  deleteSessions,
  generateToken,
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
const invalidCredentials = "INVALID_USERNAME_OR_PASSWORD";
const bannedUser = "BANNED_USER";
type CredentialFailure = typeof bannedUser | typeof invalidCredentials;

export function createSessionAuthentication(options: {
  db: Database;
  authSecret: string;
  appUrl: string;
  cookie: ReturnType<typeof createSessionCookie>;
  mail?: MailNotificationAdapter;
  settings: SettingsReader;
  publishPasswordReset: (sessions: readonly RevocableSession[]) => Promise<void>;
}) {
  const { db, authSecret, appUrl, cookie, mail, settings, publishPasswordReset } = options;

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

  return {
    recordSignInFailure,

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
            banned: users.banned,
            deletedAt: users.deletedAt,
            locale: users.locale,
            timezone: users.timezone,
          },
          operatorBanned: operator.banned,
          operatorDeletedAt: operator.deletedAt,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .leftJoin(operator, eq(operator.id, sessions.impersonatedBy))
        .where(and(eq(sessions.tokenHash, tokenHash), activeSession()));
      if (!record || record.user.deletedAt !== null) return { session: null, renew: undefined };

      const now = new Date();
      const renewalDue =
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
      const { username, password, ip, userAgent } = input;
      if (password.length > USER_PASSWORD_MAX_LENGTH) {
        await recordSignInFailure(input, "PASSWORD_TOO_LONG");
        throw new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.credentialsFormat");
      }
      const [credential] = await db
        .select({ id: users.id, passwordHash: users.passwordHash })
        .from(users)
        .where(
          and(
            sql`lower(${users.username}) = ${username.trim().toLowerCase()}`,
            isNull(users.deletedAt),
          ),
        );
      if (!(await verifyPassword(password, credential?.passwordHash)) || !credential) {
        return rejectSignIn(input, invalidCredentials);
      }

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            user: sessionUser,
            passwordHash: users.passwordHash,
            banned: users.banned,
            deletedAt: users.deletedAt,
          })
          .from(users)
          .where(eq(users.id, credential.id))
          .for("update");
        // Verify against the same credential that existed before a concurrent change or reset.
        if (!locked || locked.deletedAt !== null || locked.passwordHash !== credential.passwordHash)
          return invalidCredentials;
        if (locked.banned) return bannedUser;

        const issued = await insertSession(tx, authSecret, {
          userId: locked.user.id,
          ipAddress: ip,
          userAgent,
        });
        await tx.insert(schema.sysLoginLogs).values({
          username: locked.user.username,
          userId: locked.user.id,
          ip,
          userAgent,
          status: "success",
        });
        return { user: locked.user, issued };
      });
      if (typeof result === "string") return rejectSignIn(input, result);
      return {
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
      return { setCookies: [cookie.clear()] };
    },

    async requestPasswordReset(email: string, preferences: RegionalPreferences) {
      const issued = await db.transaction(async (tx) => {
        const [user] = await tx
          .select({ id: users.id, email: users.email, banned: users.banned })
          .from(users)
          .where(
            and(
              sql`lower(${users.email}) = ${email.trim().toLowerCase()}`,
              isNull(users.deletedAt),
            ),
          )
          .for("update");
        if (!user || user.banned) return null;

        const token = generateToken();
        const now = new Date();
        const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
        await tx.delete(resetTokens).where(eq(resetTokens.userId, user.id));
        await tx.insert(resetTokens).values({
          id: randomUUID(),
          userId: user.id,
          tokenHash: hashToken(authSecret, "password-reset", token),
          createdAt: now,
          expiresAt,
        });
        return { userId: user.id, email: user.email, token, expiresAt };
      });
      await recordCommittedAuditDiff({ meta: { accepted: true } });
      if (issued && mail) {
        void sendPasswordResetEmail({ appUrl, mail, settings, preferences, ...issued }).catch(() =>
          logger.error({ userId: issued.userId }, "Password reset email delivery failed"),
        );
      }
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

      const passwordHash = await hashPassword(input.newPassword);
      const revoked = await db.transaction(async (tx) => {
        // Both issuance and consumption lock User before touching the reset token rows.
        const [user] = await tx
          .select({ banned: users.banned, deletedAt: users.deletedAt })
          .from(users)
          .where(eq(users.id, candidate.userId))
          .for("update");
        if (!user || user.banned || user.deletedAt !== null)
          throw DomainError.badRequest("errors.resetTokenInvalid");

        const [used] = await tx
          .delete(resetTokens)
          .where(and(matchingToken, eq(resetTokens.userId, candidate.userId)))
          .returning({ userId: resetTokens.userId });
        if (!used) throw DomainError.badRequest("errors.resetTokenInvalid");

        await tx
          .update(users)
          .set({ passwordHash, updatedAt: new Date() })
          .where(eq(users.id, used.userId));
        return deleteSessions(tx, sessionsRelatedTo(used.userId));
      });
      await recordCommittedAuditDiff({
        verifiedUserId: candidate.userId,
        meta: { allSessionsRevoked: true },
      });
      await publishPasswordReset(revoked);
    },
  };
}

const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

async function sendPasswordResetEmail(options: {
  appUrl: string;
  mail: MailNotificationAdapter;
  settings: SettingsReader;
  userId: string;
  email: string;
  token: string;
  expiresAt: Date;
  preferences: RegionalPreferences;
}) {
  const { appUrl, mail, settings, userId, email, token, expiresAt, preferences } = options;
  const t = createApiTranslator(preferences.locale);
  const formattedExpiry = createApiFormatter(preferences).dateTime(expiresAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const url = new URL("/reset-password", appUrl);
  // Fragments keep the credential out of page requests, proxy logs, and referrer headers.
  url.hash = new URLSearchParams({ token }).toString();
  await mail.sendMail({
    to: [email],
    subject: t("mail.resetSubject", { siteName: await settings.get(siteNameSetting) }),
    text: t("mail.resetBody", {
      url: url.href,
      expiresAt: formattedExpiry,
      timezone: preferences.timezone,
    }),
    sensitiveContent: true,
    context: { purpose: "password-reset", userId },
  });
}
