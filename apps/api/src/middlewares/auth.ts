import { type Database, schema } from "@workspace/db";
import { type AuthzSnapshot, ERROR_CODES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";

import { DomainError } from "../lib/errors";
import { applyRequestPreferences } from "../lib/i18n";
import { setRequestLogActor } from "../lib/observability";
import { appendSetCookies, type AppBindings } from "../lib/openapi";
import type { AuthzService } from "../modules/authz/service";
import type { CurrentSessionDto } from "../modules/sessions/schema";
import type { SessionGovernanceService } from "../modules/sessions/service";

export interface AuthMiddlewareOptions {
  sessionGovernance: Pick<SessionGovernanceService, "readSession">;
  db: Database;
  authzService?: AuthzService;
  /**
   * Allow an active Impersonation session to escape via stop-impersonating even if the target
   * User is disabled. A disabled impersonating operator is ALWAYS rejected.
   */
  allowBannedWhenImpersonating?: boolean;
}

export function requireAuthContext(c: Context<AppBindings>): CurrentSessionDto {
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
    const { session, setCookies } = await options.sessionGovernance.readSession(c.req.raw.headers);
    appendSetCookies(c, setCookies);

    if (!session) {
      return c.json(
        {
          code: ERROR_CODES.UNAUTHORIZED,
          message: "Unauthorized",
          requestId: c.get("requestId"),
        },
        401,
      );
    }

    const { authContext, banned, preferences } = session;
    const { impersonatedBy, userId } = authContext;
    applyRequestPreferences(c, { user: preferences, impersonating: Boolean(impersonatedBy) });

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

    if (banned && !(options.allowBannedWhenImpersonating && impersonatedBy)) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "User disabled",
          requestId: c.get("requestId"),
        },
        403,
      );
    }

    c.set("auth", authContext);
    setRequestLogActor({ userId, impersonatedBy });

    if (options.authzService) {
      const snapshot = await options.authzService.getSnapshot(userId);
      c.set("authz", snapshot);
    }

    await next();
    return undefined;
  });
}
