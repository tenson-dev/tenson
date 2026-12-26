import { type AuthzSnapshot, ERROR_CODES } from "@tenson/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";

import { DomainError, jsonHttpError } from "../lib/errors";
import { applyRequestPreferences } from "../lib/http/i18n";
import { appendSetCookies, type AppBindings } from "../lib/http/openapi";
import { setRequestLogActor } from "../lib/infra/observability";
import type { AuthzService } from "../modules/authz/service";
import type { CurrentSessionDto } from "../modules/sessions/schema";
import type { SessionGovernanceService } from "../modules/sessions/service";

export interface AuthMiddlewareOptions {
  sessionGovernance: Pick<SessionGovernanceService, "readSession">;
  authzService?: AuthzService;
  allowPasswordChange?: boolean;
  allowMfaSetup?: boolean;
}

export function requireAuthContext(c: Context<AppBindings>): CurrentSessionDto {
  const authCtx = c.get("auth");
  if (!authCtx) {
    throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
  }
  return authCtx;
}

export function requireAuthzContext(c: Context<AppBindings>): AuthzSnapshot {
  const authz = c.get("authz");
  if (!authz) {
    throw new DomainError(401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
  }
  return authz;
}

export const blockImpersonation = createMiddleware<AppBindings>(async (c, next) => {
  if (c.get("auth")?.impersonatedBy) {
    throw DomainError.forbidden("errors.impersonationReadOnly");
  }
  await next();
});

export function createAuthMiddleware(options: AuthMiddlewareOptions) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const { session, renew } = await options.sessionGovernance.readSession(c.req.raw.headers);

    if (!session) {
      return jsonHttpError(c, 401, ERROR_CODES.UNAUTHORIZED, "errors.unauthorized");
    }

    const { authContext, banned, operatorBanned, preferences } = session;
    const { impersonatedBy, userId } = authContext;
    applyRequestPreferences(c, { user: preferences, impersonating: Boolean(impersonatedBy) });

    if (operatorBanned) {
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.operatorDisabled");
    }

    if (banned) {
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.userDisabled");
    }

    if (session.passwordChangeRequired && !options.allowPasswordChange) {
      // /api/me is blocked too. Tell Admin which action is allowed without exposing either User.
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.passwordChangeRequired", {
        action: impersonatedBy ? "stopImpersonation" : "changePassword",
      });
    }

    if (session.mfaSetupRequired && !options.allowMfaSetup) {
      return jsonHttpError(c, 403, ERROR_CODES.FORBIDDEN, "errors.mfaSetupRequired", {
        action: impersonatedBy ? "stopImpersonation" : "setupMfa",
      });
    }

    c.set("auth", authContext);
    setRequestLogActor({ userId, impersonatedBy });

    if (options.authzService) {
      const snapshot = await options.authzService.getSnapshot(userId);
      c.set("authz", snapshot);
    }

    await next();
    // A route that issues a replacement Session decides which credential the browser keeps.
    if (renew && !c.res.headers.has("Set-Cookie")) {
      const renewedCookie = await renew();
      if (renewedCookie) appendSetCookies(c, [renewedCookie]);
    }
    return undefined;
  });
}
