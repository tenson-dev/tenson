import { type AuthInstance, REDIS_AUTH_PREFIX } from "@workspace/auth/server";
import { type Database, type DbSelectable, schema } from "@workspace/db";
import {
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
  type SessionRevokeReason,
} from "@workspace/shared";
import { and, eq, gt, inArray, or } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import type { RealtimeEventHub } from "../events/hub";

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
  message?: string;
  /** Optional governance predicate evaluated after the single session lookup, before revocation. */
  authorize?: (summary: ActiveSessionSummary) => Promise<void>;
}

export interface RevokeUserSessionsInput {
  headers: Headers;
  userId: string;
  reason?: SessionRevokeReason;
  message?: string;
  impersonationMessage?: string;
}

export interface RevokeUserSessionsResult {
  revokedImpersonationCount: number;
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
  message?: string;
  impersonationMessage?: string;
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
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; statusCode?: unknown; message?: unknown };
  if (candidate.name !== "APIError") return false;
  if (typeof candidate.statusCode === "number" && candidate.statusCode < 500) {
    return true;
  }
  const message = typeof candidate.message === "string" ? candidate.message : "";
  return (
    message.includes("Failed to find admin session") ||
    message.includes("You are not impersonating anyone")
  );
}

/**
 * Controlled server-side identity & Session governance adapter over Better Auth (ADR-0003).
 *
 * External HTTP access to `/api/auth/admin/*` is hard-blocked. RBAC business modules invoke these
 * methods in-process only after passing custom Permission and Data Scope checks. Owns the full
 * Session termination lifecycle: Better Auth revocation, Redis secondary storage purge, operator
 * Impersonation termination, and real-time `session.revoked` SSE fan-out.
 */
export function createSessionGovernanceService(
  auth: AuthInstance,
  db: Database,
  redis: Redis,
  eventHub: RealtimeEventHub,
) {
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
    message: string;
    impersonationMessage?: string;
    impersonationSessionIds: readonly string[];
  }): Promise<void> {
    const revokedAt = new Date().toISOString();
    const impMessage = params.impersonationMessage ?? params.message;
    await Promise.all([
      eventHub.publishToUser(params.userId, {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: params.reason,
          message: params.message,
          userId: params.userId,
          revokedAt,
        },
      }),
      ...params.impersonationSessionIds.map((sessionId) =>
        eventHub.publishToSession(sessionId, {
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: {
            reason: params.reason,
            message: impMessage,
            sessionId,
            userId: params.userId,
            revokedAt,
          },
        }),
      ),
    ]);
  }

  return {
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
        message: `您的用户已被管理员停用（${effectiveReason}），当前会话已强制下线`,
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
        .where(and(eq(schema.session.userId, userId), gt(schema.session.expiresAt, new Date())));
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
        throw DomainError.notFound("在线会话不存在或已过期");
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

      await eventHub.publishToSession(targetSession.id, {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: input.reason ?? SESSION_REVOKE_REASONS.SESSION_REVOKED,
          message: input.message ?? "您的当前会话已被管理员强制下线，请重新登录",
          sessionId: targetSession.id,
          userId: targetSession.userId,
          revokedAt: new Date().toISOString(),
        },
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
        message: input.message ?? "管理员已强制下线您的全部活跃会话，请重新登录",
        impersonationMessage: input.impersonationMessage,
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
      const redisKeys = new Set<string>([`${REDIS_AUTH_PREFIX}active-sessions-${userId}`]);
      const impersonationSessionIds: string[] = [];
      const impersonationEntries: Array<{ id: string; token: string; userId: string }> = [];

      for (const sess of sessions) {
        redisKeys.add(`${REDIS_AUTH_PREFIX}${sess.token}`);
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
            redisKeys.add(`${REDIS_AUTH_PREFIX}active-sessions-${failed.userId}`);
            console.error(
              "[sessions] Failed to revoke impersonation session via Better Auth during user deletion; falling back to direct DB cleanup",
              {
                sessionId: failed.id,
                targetUserId: failed.userId,
                operatorUserId: userId,
                error:
                  result.reason instanceof Error ? result.reason.message : String(result.reason),
              },
            );
          }
        }

        if (fallbackDeleteIds.length > 0) {
          await db
            .delete(schema.session)
            .where(inArray(schema.session.id, fallbackDeleteIds))
            .catch((error) => {
              console.error(
                "[sessions] Fallback deletion of orphaned impersonation sessions failed",
                {
                  sessionIds: fallbackDeleteIds,
                  operatorUserId: userId,
                  error: error instanceof Error ? error.message : String(error),
                },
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
        message: input.message ?? "您的用户已被管理员删除，当前会话已强制下线",
        impersonationMessage: input.impersonationMessage,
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
          throw DomainError.badRequest("Unable to restore original operator session");
        }
        throw error;
      }
    },
  };
}

export type SessionGovernanceService = ReturnType<typeof createSessionGovernanceService>;
