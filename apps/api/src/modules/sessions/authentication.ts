import { type Database, schema } from "@workspace/db";
import { ERROR_CODES } from "@workspace/shared";
import { APIError } from "better-auth/api";
import { eq, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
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
      return new DomainError(401, ERROR_CODES.UNAUTHORIZED, "用户名或密码错误，请核对后重试。");
    case 403:
      return DomainError.forbidden("该用户已被停用，请联系系统管理员。");
    case 400:
    case 422:
      return new DomainError(400, ERROR_CODES.BAD_REQUEST, "用户名或密码格式无效。");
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
      const session = response
        ? {
            authContext: toCurrentSessionDto(response),
            banned: response.user.banned,
          }
        : null;
      return { session, setCookies: responseHeaders?.getSetCookie() ?? [] };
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
        throw new DomainError(503, ERROR_CODES.SERVICE_UNAVAILABLE, "退出登录失败，请稍后重试。");
      }
      return { setCookies: result.headers?.getSetCookie() ?? [] };
    },
  };
}
