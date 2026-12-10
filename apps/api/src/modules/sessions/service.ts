import { type Database, type DbSelectable, schema } from "@workspace/db";
import {
  ERROR_CODES,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
  type SessionRevocationCopy,
  type SessionRevokeReason,
} from "@workspace/shared";
import { APIError } from "better-auth/api";
import Bowser from "bowser";
import { and, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { logger } from "../../lib/observability";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";
import { recordAuditDiff } from "../../middlewares/audit";
import type { RealtimeEventHub } from "../events/hub";
import { createSessionAuthentication } from "./authentication";
import { type AuthInstance, invalidateRevokedSessionCache, withAuthTransaction } from "./engine";

export interface CreateManagedUserInput {
  email: string;
  password: string;
  name: string;
  username: string;
  deptId: number;
  createdBy: string;
}

export interface SetUserPasswordInput {
  headers: Headers;
  userId: string;
  newPassword: string;
}

export interface BanUserInput {
  headers: Headers;
  userId: string;
  banReason?: string;
  banExpiresIn?: number;
}

export interface UnbanUserInput {
  headers: Headers;
  userId: string;
}

export interface ActiveSessionSummary {
  id: string;
  userId: string;
  ipAddress: string | null;
  impersonatedBy: string | null;
}

export interface RevokeActiveSessionByIdInput {
  headers: Headers;
  sessionId: string;
  reason?: SessionRevokeReason;
  /** Optional governance predicate evaluated after the single session lookup, before revocation. */
  authorize?: (summary: ActiveSessionSummary) => Promise<void>;
}

export interface RevokeUserSessionsInput {
  headers: Headers;
  userId: string;
  reason?: SessionRevokeReason;
}

export interface RevokeUserSessionsResult {
  revokedImpersonationCount: number;
}

interface OwnSessionScope {
  userId: string;
  sessionId: string;
}

interface CapturedSessionForPurge {
  id: string;
  token: string;
  userId: string;
  impersonatedBy: string | null;
  expiresAt: Date;
}

/** Opaque handle returned inside a User deletion transaction and consumed post-commit. */
export interface DeletedUserSessionSnapshot {
  readonly userId: string;
  readonly capturedCount: number;
  readonly __sessions: readonly CapturedSessionForPurge[];
}

export interface PurgeDeletedUserSessionsInput {
  headers: Headers;
  snapshot: DeletedUserSessionSnapshot;
  reason?: SessionRevokeReason;
}

export interface ImpersonateUserInput {
  headers: Headers;
  userId: string;
}

export interface StopImpersonatingInput {
  headers: Headers;
}

function getSetCookies(headers: Headers | undefined): string[] {
  if (!headers) return [];
  return headers.getSetCookie();
}

function isRecoverableImpersonationError(error: unknown): boolean {
  if (!(error instanceof APIError)) return false;
  if (error.statusCode < 500) {
    return true;
  }
  return (
    error.message.includes("Failed to find admin session") ||
    error.message.includes("You are not impersonating anyone")
  );
}

/**
 * Controlled server-side identity & Session governance adapter over Better Auth (ADR-0003).
 *
 * Hono business routes invoke these methods after their Permission and Data Scope checks.
 * This service coordinates Better Auth revocation, Redis secondary storage purge, operator
 * Impersonation termination, and real-time `session.revoked` SSE fan-out.
 */
export function createSessionGovernanceService(
  auth: AuthInstance,
  db: Database,
  redis: Redis,
  eventHub: RealtimeEventHub,
) {
  function ownActiveSessions(userId: string) {
    return and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date()));
  }

  async function publishSessionRevocation(input: {
    sessionId: string;
    userId: string;
    reason: SessionRevokeReason;
    copy: SessionRevocationCopy;
  }) {
    const { copy, ...session } = input;
    await eventHub.publishToSession(session.sessionId, {
      type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
      payload: { ...session, ...copy, revokedAt: new Date().toISOString() },
    });
  }

  function deleteOwnSessions(
    source: Pick<Database, "delete">,
    actor: OwnSessionScope,
    targetId?: string,
  ) {
    return source
      .delete(schema.session)
      .where(
        and(
          ownActiveSessions(actor.userId),
          ne(schema.session.id, actor.sessionId),
          targetId ? eq(schema.session.id, targetId) : undefined,
        ),
      )
      .returning({ id: schema.session.id, token: schema.session.token });
  }

  async function finishOwnSessionRevocation(
    actor: OwnSessionScope,
    rows: Awaited<ReturnType<typeof deleteOwnSessions>>,
    reason: SessionRevokeReason,
    copy: SessionRevocationCopy,
  ) {
    await invalidateRevokedSessionCache(
      redis,
      rows.map(({ token }) => token),
    ).catch((error) => {
      // PostgreSQL already committed. A Redis outage cannot restore Session admission.
      logger.error(
        { userId: actor.userId, count: rows.length, errorName: error.name },
        "Could not invalidate revoked Session cache",
      );
    });
    await Promise.all(
      rows.map(({ id }) =>
        publishSessionRevocation({
          sessionId: id,
          userId: actor.userId,
          reason,
          copy,
        }),
      ),
    );
    return { revokedCount: rows.length };
  }

  /**
   * Queries and revokes any active Impersonation Sessions initiated by `operatorUserId` in one
   * pass so banning or kicking an operator terminates Sessions they are impersonating and returns
   * the exact terminated Session IDs for SSE notification without a TOCTOU window (ADR-0003).
   */
  async function revokeImpersonationSessionsByOperator(
    headers: Headers,
    operatorUserId: string,
  ): Promise<string[]> {
    const now = new Date();
    const rows = await db
      .select({
        id: schema.session.id,
        token: schema.session.token,
        expiresAt: schema.session.expiresAt,
      })
      .from(schema.session)
      .where(eq(schema.session.impersonatedBy, operatorUserId));

    await Promise.all(
      rows.map((row) =>
        auth.api.revokeUserSession({
          headers,
          body: { sessionToken: row.token },
        }),
      ),
    );

    return rows.filter((row) => row.expiresAt > now).map((row) => row.id);
  }

  async function publishUserRevocationFanOut(params: {
    userId: string;
    reason: SessionRevokeReason;
    copy: SessionRevocationCopy;
    impersonationCopy?: SessionRevocationCopy;
    impersonationSessionIds: readonly string[];
  }): Promise<void> {
    const revokedAt = new Date().toISOString();
    const impersonationCopy = params.impersonationCopy ?? params.copy;
    await Promise.all([
      eventHub.publishToUser(params.userId, {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: params.reason,
          ...params.copy,
          userId: params.userId,
          revokedAt,
        },
      }),
      ...params.impersonationSessionIds.map((sessionId) =>
        eventHub.publishToSession(sessionId, {
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: {
            reason: params.reason,
            ...impersonationCopy,
            sessionId,
            userId: params.userId,
            revokedAt,
          },
        }),
      ),
    ]);
  }

  return {
    ...createSessionAuthentication(auth, db),

    async listOwnActiveSessions(actor: OwnSessionScope) {
      const rows = await db
        .select({
          id: schema.session.id,
          ipAddress: schema.session.ipAddress,
          userAgent: schema.session.userAgent,
          createdAt: schema.session.createdAt,
          expiresAt: schema.session.expiresAt,
        })
        .from(schema.session)
        .where(and(ownActiveSessions(actor.userId), isNull(schema.session.impersonatedBy)))
        .orderBy(desc(schema.session.updatedAt), desc(schema.session.createdAt));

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

    async revokeOwnSessions(actor: OwnSessionScope, options: { targetId?: string }) {
      if (options.targetId === actor.sessionId) {
        throw DomainError.badRequest("errors.signOutCurrentSession");
      }
      const rows = await deleteOwnSessions(db, actor, options.targetId);
      if (options.targetId && rows.length === 0) {
        throw DomainError.notFound("errors.sessionNotFound");
      }
      recordAuditDiff({ meta: { revokedSessionIds: rows.map(({ id }) => id) } });
      return finishOwnSessionRevocation(
        actor,
        rows,
        options.targetId
          ? SESSION_REVOKE_REASONS.SESSION_REVOKED
          : SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        { messageKey: "sessionRevocation.ownDevice" },
      );
    },

    async changeOwnPassword(
      actor: OwnSessionScope,
      headers: Headers,
      input: { currentPassword: string; newPassword: string; revokeOtherSessions: boolean },
    ) {
      let revoked: Awaited<ReturnType<typeof deleteOwnSessions>>;
      try {
        revoked = await withAuthTransaction(auth, db, async (tx) => {
          // Serialize password verification for the same User before Better Auth reads the hash.
          await tx
            .select({ id: schema.user.id })
            .from(schema.user)
            .where(eq(schema.user.id, actor.userId))
            .for("update");
          const [current] = await tx
            .select({ id: schema.session.id })
            .from(schema.session)
            .where(and(ownActiveSessions(actor.userId), eq(schema.session.id, actor.sessionId)))
            .for("update");
          if (!current)
            throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.sessionExpired");

          // Better Auth's bulk switch also rotates the current Session. Preserve its SSE identity.
          await auth.api.changePassword({
            headers,
            body: {
              currentPassword: input.currentPassword,
              newPassword: input.newPassword,
              revokeOtherSessions: false,
            },
          });
          return input.revokeOtherSessions ? deleteOwnSessions(tx, actor) : [];
        });
      } catch (error) {
        if (error instanceof APIError && error.body?.code === "INVALID_PASSWORD") {
          throw DomainError.badRequest("errors.currentPasswordInvalid");
        }
        throw error;
      }
      recordAuditDiff({
        meta: {
          revokeOtherSessions: input.revokeOtherSessions,
          revokedSessionIds: revoked.map(({ id }) => id),
        },
      });
      return finishOwnSessionRevocation(
        actor,
        revoked,
        SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        { messageKey: "sessionRevocation.passwordChanged" },
      );
    },

    async createUser(input: CreateManagedUserInput) {
      return auth.api.createUser({
        body: {
          email: input.email,
          password: input.password,
          name: input.name,
          role: "user",
          data: {
            username: input.username,
            deptId: input.deptId,
            createdBy: input.createdBy,
          },
        },
      });
    },

    async setUserPassword(input: SetUserPasswordInput) {
      return auth.api.setUserPassword({
        headers: input.headers,
        body: {
          userId: input.userId,
          newPassword: input.newPassword,
        },
      });
    },

    async banUser(input: BanUserInput) {
      const effectiveReason = input.banReason || "管理员停用";
      const banned = await auth.api.banUser({
        headers: input.headers,
        body: {
          userId: input.userId,
          banReason: effectiveReason,
          ...(input.banExpiresIn !== undefined ? { banExpiresIn: input.banExpiresIn } : {}),
        },
      });
      const impersonationSessionIds = await revokeImpersonationSessionsByOperator(
        input.headers,
        input.userId,
      );
      await publishUserRevocationFanOut({
        userId: input.userId,
        reason: SESSION_REVOKE_REASONS.USER_BANNED,
        copy: input.banReason
          ? {
              messageKey: "sessionRevocation.bannedWithReason",
              messageParams: { reason: input.banReason },
            }
          : { messageKey: "sessionRevocation.banned" },
        impersonationSessionIds,
      });
      return banned;
    },

    async unbanUser(input: UnbanUserInput) {
      return auth.api.unbanUser({
        headers: input.headers,
        body: { userId: input.userId },
      });
    },

    async listActiveSessionSummariesByUser(
      userId: string,
    ): Promise<Array<{ id: string; impersonatedBy: string | null }>> {
      return db
        .select({
          id: schema.session.id,
          impersonatedBy: schema.session.impersonatedBy,
        })
        .from(schema.session)
        .where(ownActiveSessions(userId));
    },

    async isSessionImpersonatedBy(sessionId: string, operatorUserId: string): Promise<boolean> {
      const rows = await db
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(
          and(eq(schema.session.id, sessionId), eq(schema.session.impersonatedBy, operatorUserId)),
        )
        .limit(1);
      return rows.length > 0;
    },

    async revokeActiveSessionById(
      input: RevokeActiveSessionByIdInput,
    ): Promise<ActiveSessionSummary> {
      const [targetSession] = await db
        .select({
          id: schema.session.id,
          token: schema.session.token,
          userId: schema.session.userId,
          ipAddress: schema.session.ipAddress,
          impersonatedBy: schema.session.impersonatedBy,
          expiresAt: schema.session.expiresAt,
        })
        .from(schema.session)
        .where(eq(schema.session.id, input.sessionId))
        .limit(1);

      if (!targetSession || targetSession.expiresAt <= new Date()) {
        throw DomainError.notFound("errors.sessionNotFound");
      }

      const summary: ActiveSessionSummary = {
        id: targetSession.id,
        userId: targetSession.userId,
        ipAddress: targetSession.ipAddress,
        impersonatedBy: targetSession.impersonatedBy,
      };

      if (input.authorize) {
        await input.authorize(summary);
      }

      await auth.api.revokeUserSession({
        headers: input.headers,
        body: { sessionToken: targetSession.token },
      });

      await publishSessionRevocation({
        reason: input.reason ?? SESSION_REVOKE_REASONS.SESSION_REVOKED,
        copy: { messageKey: "sessionRevocation.forced" },
        sessionId: targetSession.id,
        userId: targetSession.userId,
      });

      return summary;
    },

    async revokeUserSessions(input: RevokeUserSessionsInput): Promise<RevokeUserSessionsResult> {
      await auth.api.revokeUserSessions({
        headers: input.headers,
        body: { userId: input.userId },
      });
      const impersonationSessionIds = await revokeImpersonationSessionsByOperator(
        input.headers,
        input.userId,
      );

      await publishUserRevocationFanOut({
        userId: input.userId,
        reason: input.reason ?? SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
        copy: { messageKey: "sessionRevocation.forcedAll" },
        impersonationCopy: { messageKey: "sessionRevocation.operatorRevoked" },
        impersonationSessionIds,
      });

      return {
        revokedImpersonationCount: impersonationSessionIds.length,
      };
    },

    /**
     * Transaction-scoped helper capturing all Sessions owned by or impersonated by a User about to
     * be deleted, keeping `schema.session.token` access encapsulated inside `modules/sessions`.
     */
    async captureSessionsForUserDeletion(
      source: DbSelectable,
      userId: string,
    ): Promise<DeletedUserSessionSnapshot> {
      const sessions = await source
        .select({
          id: schema.session.id,
          token: schema.session.token,
          userId: schema.session.userId,
          impersonatedBy: schema.session.impersonatedBy,
          expiresAt: schema.session.expiresAt,
        })
        .from(schema.session)
        .where(or(eq(schema.session.userId, userId), eq(schema.session.impersonatedBy, userId)));

      return {
        userId,
        capturedCount: sessions.length,
        __sessions: sessions,
      };
    },

    /**
     * Post-commit purge for a User already deleted from PostgreSQL (`ON DELETE CASCADE` removes
     * owned `session` rows atomically inside the DB transaction): clears remaining Better Auth
     * Redis secondary-storage entries and Impersonation Sessions (with PG fallback if Better Auth
     * revocation rejects), then broadcasts SSE `session.revoked`.
     */
    async purgeDeletedUserSessions(input: PurgeDeletedUserSessionsInput): Promise<void> {
      const { userId, __sessions: sessions } = input.snapshot;
      const now = new Date();
      const redisKeys = new Set<string>([`${REDIS_KEY_PREFIXES.auth}active-sessions-${userId}`]);
      const impersonationSessionIds: string[] = [];
      const impersonationEntries: Array<{ id: string; token: string; userId: string }> = [];

      for (const sess of sessions) {
        redisKeys.add(`${REDIS_KEY_PREFIXES.auth}${sess.token}`);
        if (sess.impersonatedBy === userId && sess.userId !== userId) {
          impersonationEntries.push({ id: sess.id, token: sess.token, userId: sess.userId });
          if (sess.expiresAt > now) {
            impersonationSessionIds.push(sess.id);
          }
        }
      }

      // Revoke any Impersonation Sessions belonging to OTHER surviving Users in Better Auth + PG.
      if (impersonationEntries.length > 0) {
        const results = await Promise.allSettled(
          impersonationEntries.map((entry) =>
            auth.api.revokeUserSession({
              headers: input.headers,
              body: { sessionToken: entry.token },
            }),
          ),
        );

        const fallbackDeleteIds: string[] = [];
        for (const [index, result] of results.entries()) {
          if (result.status === "rejected") {
            const failed = impersonationEntries[index]!;
            fallbackDeleteIds.push(failed.id);
            redisKeys.add(`${REDIS_KEY_PREFIXES.auth}active-sessions-${failed.userId}`);
            logger.error(
              {
                scope: "[sessions]",
                sessionId: failed.id,
                targetUserId: failed.userId,
                operatorUserId: userId,
                err: result.reason,
              },
              "[sessions] Failed to revoke impersonation session via Better Auth during user deletion; falling back to direct DB cleanup",
            );
          }
        }

        if (fallbackDeleteIds.length > 0) {
          await db
            .delete(schema.session)
            .where(inArray(schema.session.id, fallbackDeleteIds))
            .catch((error) => {
              logger.error(
                {
                  scope: "[sessions]",
                  sessionIds: fallbackDeleteIds,
                  operatorUserId: userId,
                  err: error,
                },
                "[sessions] Fallback deletion of orphaned impersonation sessions failed",
              );
            });
        }
      }

      if (redisKeys.size > 0) {
        await redis.unlink(...Array.from(redisKeys)).catch(() => undefined);
      }

      await publishUserRevocationFanOut({
        userId,
        reason: input.reason ?? SESSION_REVOKE_REASONS.USER_DELETED,
        copy: { messageKey: "sessionRevocation.deleted" },
        impersonationSessionIds,
      });
    },

    async impersonateUser(input: ImpersonateUserInput) {
      const result = await auth.api.impersonateUser({
        headers: input.headers,
        body: { userId: input.userId },
        returnHeaders: true,
      });

      return {
        session: result.response.session,
        user: result.response.user,
        setCookies: getSetCookies(result.headers),
      };
    },

    async stopImpersonating(input: StopImpersonatingInput) {
      try {
        const result = await auth.api.stopImpersonating({
          headers: input.headers,
          returnHeaders: true,
        });

        return {
          session: result.response.session,
          user: result.response.user,
          setCookies: getSetCookies(result.headers),
        };
      } catch (error) {
        if (isRecoverableImpersonationError(error)) {
          throw DomainError.badRequest("errors.restoreOperatorSession");
        }
        throw error;
      }
    },
  };
}

export type SessionGovernanceService = ReturnType<typeof createSessionGovernanceService>;
