import type { AuthInstance } from "@workspace/auth/server";
import { type Database, schema } from "@workspace/db";
import { type AuthzSnapshot, ERROR_CODES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../lib/errors";
import { setRequestLogActor } from "../lib/observability";
import type { AppBindings } from "../lib/openapi";
import type { AuthzService } from "../modules/authz/service";

export interface AuthContext {
  userId: string;
  sessionId: string;
  sessionToken: string;
  username: string | null;
  name: string;
  email: string;
  deptId: number | null;
  impersonatedBy: string | null;
}

export interface CurrentSessionDto {
  userId: string;
  sessionId: string;
  username: string | null;
  name: string;
  email: string;
  deptId: number | null;
  impersonatedBy: string | null;
}

export interface AuthMiddlewareOptions {
  auth: AuthInstance;
  db: Database;
  authzService?: AuthzService;
  /**
   * Allow an active Impersonation session to escape via stop-impersonating even if the target
   * User is disabled. A disabled impersonating operator is ALWAYS rejected.
   */
  allowBannedWhenImpersonating?: boolean;
}

export function toCurrentSessionDto(source: {
  user: {
    id: string;
    username?: string | null;
    name: string;
    email: string;
    deptId?: unknown;
  };
  session: {
    id: string;
    impersonatedBy?: string | null;
  };
}): CurrentSessionDto {
  return {
    userId: source.user.id,
    sessionId: source.session.id,
    username: source.user.username ?? null,
    name: source.user.name,
    email: source.user.email,
    deptId: typeof source.user.deptId === "number" ? source.user.deptId : null,
    impersonatedBy: source.session.impersonatedBy ?? null,
  };
}

export function requireAuthContext(c: Context<AppBindings>): AuthContext {
  const authCtx = c.get("auth");
  if (!authCtx) {
    throw new HTTPException(401, { message: "Unauthorized" });
  }
  return authCtx;
}

export function requireAuthzContext(c: Context<AppBindings>): AuthzSnapshot {
  const authz = c.get("authz");
  if (!authz) {
    throw new HTTPException(401, { message: "Unauthorized" });
  }
  return authz;
}

export const blockImpersonation = createMiddleware<AppBindings>(async (c, next) => {
  if (requireAuthContext(c).impersonatedBy) {
    throw DomainError.forbidden("模拟登录期间无法修改个人资料或安全设置");
  }
  await next();
});

export function createAuthMiddleware(options: AuthMiddlewareOptions) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const result = await options.auth.api.getSession({
      headers: c.req.raw.headers,
      returnHeaders: true,
    });

    for (const cookie of result.headers?.getSetCookie() ?? []) {
      c.header("Set-Cookie", cookie, { append: true });
    }

    const sessionData = result.response;
    if (!sessionData) {
      return c.json(
        {
          code: ERROR_CODES.UNAUTHORIZED,
          message: "Unauthorized",
          requestId: c.get("requestId"),
        },
        401,
      );
    }

    const impersonatedBy = sessionData.session.impersonatedBy ?? null;

    // Defense-in-depth (ADR-0003): verify an impersonating operator has not been disabled.
    if (impersonatedBy) {
      const [operatorRow] = await options.db
        .select({ banned: schema.user.banned })
        .from(schema.user)
        .where(eq(schema.user.id, impersonatedBy))
        .limit(1);
      if (!operatorRow || operatorRow.banned) {
        return c.json(
          {
            code: ERROR_CODES.FORBIDDEN,
            message: "Impersonating operator disabled",
            requestId: c.get("requestId"),
          },
          403,
        );
      }
    }

    if (sessionData.user.banned && !(options.allowBannedWhenImpersonating && impersonatedBy)) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "User disabled",
          requestId: c.get("requestId"),
        },
        403,
      );
    }

    const dto = toCurrentSessionDto(sessionData);
    c.set("auth", {
      ...dto,
      sessionToken: sessionData.session.token,
    });
    setRequestLogActor({
      userId: dto.userId,
      impersonatedBy: dto.impersonatedBy,
    });

    if (options.authzService) {
      const snapshot = await options.authzService.getSnapshot(sessionData.user.id);
      c.set("authz", snapshot);
    }

    await next();
    return undefined;
  });
}
