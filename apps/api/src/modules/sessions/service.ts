import type { AuthInstance } from "@workspace/auth/server";
import type { Pool } from "pg";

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

/**
 * Controlled server-side session governance boundary (ADR-0003).
 *
 * External HTTP access to `/api/auth/admin/*` is hard-blocked. Future RBAC business routes
 * (Specs 03, 05, 06) invoke these methods in-process only after passing custom Permission checks.
 */
export function createSessionGovernanceService(auth: AuthInstance, pool: Pool) {
  /**
   * Revokes any active Impersonation sessions initiated by `operatorUserId` so banning or kicking
   * an operator immediately terminates sessions they are currently impersonating (ADR-0003).
   */
  async function revokeImpersonationSessionsByOperator(headers: Headers, operatorUserId: string) {
    const result = await pool.query<{ token: string }>(
      "SELECT token FROM session WHERE impersonated_by = $1",
      [operatorUserId],
    );
    await Promise.all(
      result.rows.map((row) =>
        auth.api.revokeUserSession({
          headers,
          body: { sessionToken: row.token },
        }),
      ),
    );
  }

  return {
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
      const result = await auth.api.stopImpersonating({
        headers: input.headers,
        returnHeaders: true,
      });

      return {
        session: result.response.session,
        user: result.response.user,
        setCookies: getSetCookies(result.headers),
      };
    },
  };
}

export type SessionGovernanceService = ReturnType<typeof createSessionGovernanceService>;
