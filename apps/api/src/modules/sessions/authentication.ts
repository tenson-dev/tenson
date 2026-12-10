import { type Database, schema } from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import type { RegionalPreferences } from "@workspace/shared/i18n";
import { APIError } from "better-auth/api";
import { and, eq, gt, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import { recordAuditDiff } from "../../middlewares/audit";
import { passwordResetPreferences } from "./engine";
import type { AuthInstance } from "./engine";
import { toCurrentSessionDto } from "./schema";

export { hashPassword } from "better-auth/crypto";

interface LoginAttempt {
  username: string;
  ip: string | null;
  userAgent: string | null;
}

function toSignInError(error: APIError): DomainError | undefined {
  switch (error.statusCode) {
    case 401:
      return new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.invalidCredentials");
    case 403:
      return DomainError.forbidden("errors.userDisabled");
    case 400:
    case 422:
      return new DomainError(400, ERROR_CODES.BAD_REQUEST, "errors.credentialsFormat");
    default:
      return undefined;
  }
}

export function createInitialSuperAdminUser(
  auth: AuthInstance,
  user: { email: string; password: string; name: string; username: string; deptId: number },
) {
  const { email, password, name, username, deptId } = user;
  return auth.api.createUser({
    body: { email, password, name, role: "admin", data: { username, deptId } },
  });
}

export function createSessionAuthentication(auth: AuthInstance, db: Database) {
  async function recordSignInFailure(
    { username, ip, userAgent }: LoginAttempt,
    failReason: string,
  ) {
    // Match the normalized username used by the credential primitive in the same insert.
    const userId = db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.username, username.toLowerCase()));
    await db.insert(schema.sysLoginLogs).values({
      username,
      userId: sql`(${userId})`,
      ip,
      userAgent,
      status: "failure",
      failReason,
    });
  }

  return {
    recordSignInFailure,

    async readSession(headers: Headers) {
      const { response, headers: responseHeaders } = await auth.api.getSession({
        headers,
        returnHeaders: true,
      });
      const setCookies = responseHeaders?.getSetCookie() ?? [];
      if (!response) return { session: null, setCookies };

      // A Session revoked in PostgreSQL must stay invalid during Redis invalidation.
      const [record] = await db
        .select({
          session: { id: schema.session.id, impersonatedBy: schema.session.impersonatedBy },
          user: {
            id: schema.user.id,
            username: schema.user.username,
            name: schema.user.name,
            email: schema.user.email,
            deptId: schema.user.deptId,
            banned: schema.user.banned,
            locale: schema.user.locale,
            timezone: schema.user.timezone,
          },
        })
        .from(schema.session)
        .innerJoin(schema.user, eq(schema.user.id, schema.session.userId))
        .where(
          and(eq(schema.session.id, response.session.id), gt(schema.session.expiresAt, new Date())),
        );
      if (!record) return { session: null, setCookies: [] };

      return {
        session: {
          authContext: toCurrentSessionDto(record),
          banned: record.user.banned,
          preferences: { locale: record.user.locale, timezone: record.user.timezone },
        },
        setCookies,
      };
    },

    async signIn(input: LoginAttempt & { password: string }) {
      const { username, password, ip, userAgent } = input;
      // Sessions and Login Logs must agree on the client IP resolved at the proxy boundary.
      const headers = new Headers();
      if (ip) headers.set("x-forwarded-for", ip);
      if (userAgent) headers.set("user-agent", userAgent);

      const result = await auth.api
        .signInUsername({ headers, body: { username, password }, returnHeaders: true })
        .catch(async (error: unknown) => {
          if (!(error instanceof APIError)) throw error;
          const mapped = toSignInError(error);
          if (!mapped) throw error;
          const code = error.body?.code ?? mapped.code;
          await recordSignInFailure(input, code);
          throw mapped;
        });

      const { user, token } = result.response;
      try {
        await db.insert(schema.sysLoginLogs).values({
          username: user.username ?? username,
          userId: user.id,
          ip,
          userAgent,
          status: "success",
          failReason: null,
        });
      } catch (error) {
        // Remove the new Session if its Login Log could not be stored before issuing the Cookie.
        const { internalAdapter } = await auth.$context;
        await internalAdapter.deleteSession(token);
        throw error;
      }

      return { user, setCookies: result.headers?.getSetCookie() ?? [] };
    },

    async signOut(headers: Headers) {
      const result = await auth.api.signOut({ headers, returnHeaders: true });
      // The sign-out primitive still clears cookies when deletion fails, so confirm revocation
      // before acknowledging success to the client.
      const remainingSession = await auth.api.getSession({
        headers,
        query: { disableRefresh: true },
      });
      if (remainingSession) {
        throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "errors.signOutFailed");
      }
      return { setCookies: result.headers?.getSetCookie() ?? [] };
    },

    async requestPasswordReset(email: string, preferences: RegionalPreferences) {
      // Better Auth's mail callback runs during this call, including when delivery is deferred.
      await passwordResetPreferences.run(preferences, () =>
        auth.api.requestPasswordReset({ body: { email } }),
      );
      // An accepted request stays anonymous regardless of whether a credential was issued.
      recordAuditDiff({ meta: { accepted: true } });
    },

    async resetPassword(input: { token: string; newPassword: string }) {
      try {
        await auth.api.resetPassword({ body: input });
      } catch (error) {
        if (
          error instanceof APIError &&
          (error.body?.code === "INVALID_TOKEN" || error.body?.code === "USER_NOT_FOUND")
        ) {
          throw DomainError.badRequest("errors.resetTokenInvalid");
        }
        throw error;
      }
    },
  };
}
