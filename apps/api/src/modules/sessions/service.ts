import type { AuthInstance } from "@workspace/auth/server";
import { type Database, schema } from "@workspace/db";
import { eq } from "drizzle-orm";

import { DomainError } from "../../lib/errors";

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

export interface ListUserSessionsInput {
  headers: Headers;
  userId: string;
}

export interface RevokeUserSessionInput {
  headers: Headers;
  sessionToken: string;
}

export interface RevokeUserSessionsInput {
  headers: Headers;
  userId: string;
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
 * External HTTP access to `/api/auth/admin/*` is hard-blocked. RBAC business routes invoke these
 * methods in-process only after passing custom Permission and Data Scope checks.
 */
export function createSessionGovernanceService(auth: AuthInstance, db: Database) {
  /**
   * Revokes any active Impersonation Sessions initiated by `operatorUserId` so banning or kicking
   * an operator immediately terminates Sessions they are currently impersonating (ADR-0003).
   */
  async function revokeImpersonationSessionsByOperator(headers: Headers, operatorUserId: string) {
    const rows = await db
      .select({ token: schema.session.token })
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
      const banned = await auth.api.banUser({
        headers: input.headers,
        body: {
          userId: input.userId,
          ...(input.banReason !== undefined ? { banReason: input.banReason } : {}),
          ...(input.banExpiresIn !== undefined ? { banExpiresIn: input.banExpiresIn } : {}),
        },
      });
      await revokeImpersonationSessionsByOperator(input.headers, input.userId);
      return banned;
    },

    async unbanUser(input: UnbanUserInput) {
      return auth.api.unbanUser({
        headers: input.headers,
        body: { userId: input.userId },
      });
    },

    async listUserSessions(input: ListUserSessionsInput) {
      const result = await auth.api.listUserSessions({
        headers: input.headers,
        body: { userId: input.userId },
      });
      return result.sessions;
    },

    async revokeUserSession(input: RevokeUserSessionInput) {
      return auth.api.revokeUserSession({
        headers: input.headers,
        body: { sessionToken: input.sessionToken },
      });
    },

    async revokeUserSessions(input: RevokeUserSessionsInput) {
      const revoked = await auth.api.revokeUserSessions({
        headers: input.headers,
        body: { userId: input.userId },
      });
      await revokeImpersonationSessionsByOperator(input.headers, input.userId);
      return revoked;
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
