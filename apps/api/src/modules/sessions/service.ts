import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import {
  createAdminResetPasswordSchema,
  createNewPasswordSchema,
  ERROR_CODES,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
  type SessionRevocationCopy,
  type SessionRevokeReason,
} from "@workspace/shared";
import Bowser from "bowser";
import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff, recordCommittedAuditDiff } from "../../middlewares/audit";
import { type DatabaseTransaction } from "../authz/service";
import type { RealtimeEventHub } from "../events/hub";
import type { SettingsReader } from "../settings/reader";
import { createSessionAuthentication } from "./authentication";
import type { LoginLockout } from "./login-lockout";
import { isMfaSetupRequired } from "./mfa-policy";
import { createMfaService } from "./mfa-service";
import { verifyPassword, hashPassword } from "./password";
import {
  passwordChangeRequired,
  passwordLifecycle,
  passwordMatchesHistory,
  validatePasswordForWrite,
  writeChangedPassword,
} from "./password-policy";
import type { PasswordResetDelivery } from "./reset-mail";
import {
  activeSession,
  cookieMaxAge,
  createMfaChallengeCookie,
  createSessionCookie,
  deleteSessions,
  generateToken,
  hashToken,
  insertSession,
  regularSessionExpiry,
  regularSessionRenewalCutoff,
  revocableSession,
  type RevocableSession,
  sessionsRelatedTo,
  sessionUser,
} from "./store";

export { activeSession } from "./store";

interface OwnSessionScope {
  userId: string;
  sessionId: string;
}

interface ImpersonationScope extends OwnSessionScope {
  impersonatedBy: string;
}

interface RevokeActiveSessionByIdInput {
  sessionId: string;
  authorize: (source: DatabaseTransaction, summary: ActiveSessionSummary) => Promise<string>;
}

interface ActiveSessionSummary extends RevocableSession {
  ipAddress: string | null;
}

interface RevokeUserSessionsInput {
  userId: string;
  authorize: (
    source: DatabaseTransaction,
    sessions: readonly RevocableSession[],
  ) => Promise<string>;
}

interface Revocation {
  reason: SessionRevokeReason;
  copy: SessionRevocationCopy;
  operatorCopy?: { userId: string; copy: SessionRevocationCopy };
}

interface ImpersonateUserInput {
  targetUserId: string;
  actor: OwnSessionScope;
  ipAddress: string | null;
  userAgent: string | null;
  authorize: (source: DatabaseTransaction) => Promise<void>;
}

const users = schema.sysUsers;
const sessions = schema.sysSessions;

function activePersonalSessions(userId: string) {
  return and(eq(sessions.userId, userId), isNull(sessions.impersonatedBy), activeSession());
}

function expiredActorSession() {
  return new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.sessionExpired");
}

function lockUsers(tx: DatabaseTransaction, userIds: string[]) {
  // Impersonation can affect either User. Acquire the same locks in a stable order
  // before locking Sessions so that revocation cannot race with creating or restoring one.
  return tx
    .select({
      ...sessionUser,
      banned: users.banned,
      serviceAccount: users.serviceAccount,
      deletedAt: users.deletedAt,
      ...passwordLifecycle,
    })
    .from(users)
    .where(inArray(users.id, userIds))
    .orderBy(asc(users.id))
    .for("update");
}

function ownSessionsToRevoke(tx: DatabaseTransaction, actor: OwnSessionScope, targetId?: string) {
  const others = and(
    eq(sessions.userId, actor.userId),
    activeSession(),
    ne(sessions.id, actor.sessionId),
    targetId === undefined ? undefined : eq(sessions.id, targetId),
  );
  const parentIds = tx.select({ id: sessions.id }).from(sessions).where(others);
  // A foreign-key cascade deletes child rows but does not include them in RETURNING.
  return deleteSessions(tx, or(others, inArray(sessions.impersonatorSessionId, parentIds))!);
}

export function createSessionGovernanceService(options: {
  db: Database;
  eventHub: RealtimeEventHub;
  authSecret: string;
  appUrl: string;
  trustedOrigins?: readonly string[];
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  enqueuePasswordReset: (request: PasswordResetDelivery) => Promise<void>;
  settings: SettingsReader;
  loginLockout: LoginLockout;
}) {
  const {
    db,
    eventHub,
    authSecret,
    appUrl,
    trustedOrigins,
    fieldCryptoKeyRing,
    enqueuePasswordReset,
    settings,
    loginLockout,
  } = options;
  const cookie = createSessionCookie(appUrl);
  const mfaCookie = createMfaChallengeCookie(appUrl);

  async function publishSessionRevocations(
    rows: readonly RevocableSession[],
    revocation: Revocation,
  ) {
    const revokedAt = new Date().toISOString();
    await Promise.all(
      rows.map(({ id, userId, impersonatedBy }) => {
        const { reason, copy, operatorCopy } = revocation;
        const message =
          operatorCopy && impersonatedBy === operatorCopy.userId ? operatorCopy.copy : copy;
        return eventHub.publishToSession(id, {
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: { reason, ...message, sessionId: id, userId, revokedAt },
        });
      }),
    );
  }

  function ownRevocationResult(rows: readonly RevocableSession[], actor: OwnSessionScope) {
    return { revokedCount: rows.filter((row) => row.userId === actor.userId).length };
  }

  const mfa = createMfaService({
    db,
    authSecret,
    appUrl,
    trustedOrigins,
    fieldCryptoKeyRing,
    settings,
    loginLockout,
    sessionCookie: cookie,
    mfaCookie,
    publishMfaReset: (rows) =>
      publishSessionRevocations(rows, {
        reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.mfaReset" },
      }),
  });

  return {
    ...createSessionAuthentication({
      db,
      authSecret,
      cookie,
      enqueuePasswordReset,
      settings,
      loginLockout,
      publishPasswordReset: (rows) =>
        publishSessionRevocations(rows, {
          reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
          copy: { messageKey: "sessionRevocation.passwordReset" },
        }),
      issueMfaLoginChallenge: (tx, input) => mfa.issueLoginChallenge(tx, input),
      clearMfaLoginChallenge: (headers) => mfa.clearLoginChallenge(headers),
    }),

    mfa,
    publishSessionRevocations,
    unlockLogin: (username: string) => loginLockout.unlock(username),

    async listOwnActiveSessions(actor: OwnSessionScope) {
      const rows = await db
        .select({
          id: sessions.id,
          ipAddress: sessions.ipAddress,
          userAgent: sessions.userAgent,
          createdAt: sessions.createdAt,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .where(activePersonalSessions(actor.userId))
        .orderBy(desc(sessions.updatedAt), desc(sessions.createdAt));

      return rows.map(({ createdAt, expiresAt, ...row }) => {
        const device = row.userAgent ? Bowser.parse(row.userAgent) : null;
        return {
          ...row,
          isCurrent: row.id === actor.sessionId,
          browser: device?.browser.name ?? null,
          operatingSystem: device?.os.name ?? null,
          createdAt: createdAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        };
      });
    },

    async revokeOwnSessions(actor: OwnSessionScope, { targetId }: { targetId?: string }) {
      if (targetId === actor.sessionId)
        throw DomainError.badRequest("errors.signOutCurrentSession");

      const rows = await db.transaction(async (tx) => {
        await lockUsers(tx, [actor.userId]);
        return ownSessionsToRevoke(tx, actor, targetId);
      });
      if (targetId && rows.length === 0) throw DomainError.notFound("errors.sessionNotFound");
      await recordCommittedAuditDiff({ meta: { revokedSessionIds: rows.map(({ id }) => id) } });
      await publishSessionRevocations(rows, {
        reason: targetId
          ? SESSION_REVOKE_REASONS.SESSION_REVOKED
          : SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.ownDevice" },
      });
      return ownRevocationResult(rows, actor);
    },

    async changeOwnPassword(
      actor: OwnSessionScope,
      input: { currentPassword: string; newPassword: string; revokeOtherSessions: boolean },
    ) {
      await validatePasswordForWrite(settings, input.newPassword, createNewPasswordSchema);
      const [credential] = await db
        .select({
          passwordHash: users.passwordHash,
          banned: users.banned,
          deletedAt: users.deletedAt,
        })
        .from(users)
        .where(eq(users.id, actor.userId));
      if (!credential || credential.banned || credential.deletedAt !== null)
        throw expiredActorSession();
      if (
        !credential.passwordHash ||
        !(await verifyPassword(input.currentPassword, credential.passwordHash))
      ) {
        throw DomainError.badRequest("errors.currentPasswordInvalid");
      }
      if (
        await passwordMatchesHistory(
          db,
          settings,
          actor.userId,
          credential.passwordHash,
          input.newPassword,
        )
      ) {
        throw DomainError.badRequest("errors.passwordReused");
      }
      const passwordHash = await hashPassword(input.newPassword);
      const revoked = await db.transaction(async (tx) => {
        const [user] = await tx
          .select({
            passwordHash: users.passwordHash,
            banned: users.banned,
            deletedAt: users.deletedAt,
          })
          .from(users)
          .where(eq(users.id, actor.userId))
          .for("update");
        if (!user || user.banned || user.deletedAt !== null) throw expiredActorSession();

        const [current] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(activePersonalSessions(actor.userId), eq(sessions.id, actor.sessionId)))
          .for("update");
        if (!current) throw expiredActorSession();

        // A password change or reset can win after Argon2id has verified the prior credential.
        if (user.passwordHash === null || user.passwordHash !== credential.passwordHash) {
          throw DomainError.badRequest("errors.currentPasswordInvalid");
        }
        await writeChangedPassword(tx, {
          userId: actor.userId,
          currentHash: user.passwordHash,
          passwordHash,
          mustChangePassword: false,
        });
        return input.revokeOtherSessions ? ownSessionsToRevoke(tx, actor) : [];
      });
      await recordCommittedAuditDiff({
        meta: {
          revokeOtherSessions: input.revokeOtherSessions,
          revokedSessionIds: revoked.map(({ id }) => id),
        },
      });
      await publishSessionRevocations(revoked, {
        reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.passwordChanged" },
      });
      return ownRevocationResult(revoked, actor);
    },

    async resetUserPassword(
      userId: string,
      newPassword: string,
      mustChangePassword: boolean,
      authorize: (tx: DatabaseTransaction) => Promise<{ id: string; username: string }>,
    ) {
      await validatePasswordForWrite(settings, newPassword, createAdminResetPasswordSchema);
      const [credential] = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId));
      const [passwordHash, reused] = await Promise.all([
        hashPassword(newPassword),
        credential &&
          passwordMatchesHistory(db, settings, userId, credential.passwordHash, newPassword),
      ]);
      const { target, revoked } = await db.transaction(async (tx) => {
        const target = await authorize(tx);
        const [current] = await tx
          .select({ passwordHash: users.passwordHash })
          .from(users)
          .where(eq(users.id, target.id));
        if (!current || current.passwordHash !== credential?.passwordHash) {
          throw DomainError.conflict("errors.passwordChangedConcurrently");
        }
        if (!current.passwordHash) throw DomainError.forbidden("errors.noLocalPassword");
        if (reused) throw DomainError.badRequest("errors.passwordReused");
        await writeChangedPassword(tx, {
          userId,
          currentHash: current.passwordHash,
          passwordHash,
          mustChangePassword,
        });
        return { target, revoked: await deleteSessions(tx, sessionsRelatedTo(userId)) };
      });
      await recordCommittedAuditDiff({
        before: target,
        after: { ...target, passwordReset: true, mustChangePassword },
      });
      await publishSessionRevocations(revoked, {
        reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.passwordReset" },
      });
    },

    revokeSessionsForUsers(tx: DatabaseTransaction, userIds: readonly string[]) {
      return deleteSessions(tx, sessionsRelatedTo(...userIds));
    },

    async deleteResetTokensForUsers(tx: DatabaseTransaction, userIds: readonly string[]) {
      if (userIds.length === 0) return;
      await tx
        .delete(schema.sysPasswordResetTokens)
        .where(inArray(schema.sysPasswordResetTokens.userId, [...userIds]));
    },

    async revokeActiveSessionById(input: RevokeActiveSessionByIdInput) {
      return db.transaction(async (tx) => {
        const activeTarget = and(eq(sessions.id, input.sessionId), activeSession());
        const [target] = await tx
          .select({ ...revocableSession, ipAddress: sessions.ipAddress })
          .from(sessions)
          .where(activeTarget);
        if (!target) throw DomainError.notFound("errors.sessionNotFound");

        // Authorization locks the target User before this path takes any Session row locks.
        const targetUsername = await input.authorize(tx, target);
        const [locked] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(activeTarget)
          .for("update");
        if (!locked) throw DomainError.notFound("errors.sessionNotFound");

        const revoked = await deleteSessions(
          tx,
          or(eq(sessions.id, target.id), eq(sessions.impersonatorSessionId, target.id))!,
        );
        return { target, targetUsername, revoked };
      });
    },

    async revokeUserSessions(input: RevokeUserSessionsInput) {
      return db.transaction(async (tx) => {
        await lockUsers(tx, [input.userId]);
        const related = await tx
          .select(revocableSession)
          .from(sessions)
          .where(and(sessionsRelatedTo(input.userId), activeSession()));
        const targetUsername = await input.authorize(tx, related);
        const revoked = await deleteSessions(tx, sessionsRelatedTo(input.userId));
        return { targetUsername, revoked };
      });
    },

    async impersonateUser(input: ImpersonateUserInput) {
      const { user, issued } = await db.transaction(async (tx) => {
        const lockedUsers = await lockUsers(tx, [input.actor.userId, input.targetUserId]);
        const operator = lockedUsers.find(({ id }) => id === input.actor.userId);
        if (!operator || operator.banned || operator.deletedAt !== null)
          throw expiredActorSession();
        const target = lockedUsers.find(({ id }) => id === input.targetUserId);
        if (!target || target.deletedAt !== null) throw DomainError.notFound("errors.userNotFound");

        await input.authorize(tx);
        if (target.banned) throw DomainError.conflict("errors.impersonateDisabled");
        if (target.serviceAccount) throw DomainError.forbidden("errors.serviceAccountInteractive");

        const [original] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(eq(sessions.id, input.actor.sessionId), activePersonalSessions(operator.id)))
          .for("update");
        if (!original) throw expiredActorSession();

        if (await passwordChangeRequired(settings, ...lockedUsers)) {
          throw DomainError.forbidden("errors.passwordChangeRequired", {
            action: "changePassword",
          });
        }
        if (
          await isMfaSetupRequired(
            tx,
            settings,
            lockedUsers.map(({ id }) => id),
          )
        ) {
          throw DomainError.forbidden("errors.mfaSetupRequired", {
            action: "setupMfa",
          });
        }
        const issued = await insertSession(tx, authSecret, {
          userId: target.id,
          ipAddress: input.ipAddress,
          userAgent: input.userAgent,
          impersonator: { userId: operator.id, sessionId: original.id },
        });
        return { user: target, issued };
      });
      recordAuditDiff({
        meta: {
          targetUserId: input.targetUserId,
          targetUsername: user.username,
          operatorUserId: input.actor.userId,
        },
      });
      return {
        user,
        session: { id: issued.id, impersonatedBy: issued.impersonatedBy },
        setCookies: [cookie.set(issued.token, cookieMaxAge(issued.expiresAt))],
      };
    },

    async stopImpersonating(actor: ImpersonationScope) {
      const restored = await db.transaction(async (tx) => {
        const lockedUsers = await lockUsers(tx, [actor.userId, actor.impersonatedBy]);
        const operator = lockedUsers.find(({ id }) => id === actor.impersonatedBy);
        const target = lockedUsers.find(({ id }) => id === actor.userId);
        if (
          !operator ||
          operator.banned ||
          operator.deletedAt !== null ||
          !target ||
          target.banned ||
          target.deletedAt !== null
        )
          throw expiredActorSession();

        const scope = and(
          eq(sessions.id, actor.sessionId),
          eq(sessions.userId, actor.userId),
          eq(sessions.impersonatedBy, actor.impersonatedBy),
          activeSession(),
        );
        const [candidate] = await tx
          .select({ parentId: sessions.impersonatorSessionId })
          .from(sessions)
          .where(scope);
        if (!candidate?.parentId) throw expiredActorSession();

        // Lock the original before its child, matching the order used by FOR UPDATE and CASCADE
        // when an operator Session is revoked concurrently.
        const [original] = await tx
          .select({
            id: sessions.id,
            createdAt: sessions.createdAt,
            expiresAt: sessions.expiresAt,
          })
          .from(sessions)
          .where(and(eq(sessions.id, candidate.parentId), activePersonalSessions(operator.id)))
          .for("update");
        const [current] = await tx
          .select({ id: sessions.id })
          .from(sessions)
          .where(and(scope, eq(sessions.impersonatorSessionId, candidate.parentId)))
          .for("update");
        if (!current) throw expiredActorSession();
        if (!original) throw DomainError.badRequest("errors.restoreOperatorSession");

        const now = new Date();
        const token = generateToken();
        const renewedExpiry = regularSessionExpiry(now, original.createdAt);
        const expiresAt =
          original.expiresAt <= regularSessionRenewalCutoff(now) &&
          original.expiresAt < renewedExpiry
            ? renewedExpiry
            : original.expiresAt;
        await tx
          .update(sessions)
          .set({ tokenHash: hashToken(authSecret, "session", token), updatedAt: now, expiresAt })
          .where(eq(sessions.id, original.id));
        await tx.delete(sessions).where(eq(sessions.id, current.id));
        return {
          user: operator,
          session: { id: original.id, impersonatedBy: null },
          token,
          expiresAt,
        };
      });
      recordAuditDiff({
        meta: {
          restoredUserId: restored.user.id,
          previousTargetUserId: actor.userId,
          operatorUserId: actor.impersonatedBy,
        },
      });
      return {
        user: restored.user,
        session: restored.session,
        setCookies: [cookie.set(restored.token, cookieMaxAge(restored.expiresAt))],
      };
    },
  };
}

export type SessionGovernanceService = ReturnType<typeof createSessionGovernanceService>;
