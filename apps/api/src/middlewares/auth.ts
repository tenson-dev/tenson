import type { AuthInstance } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";
import { createMiddleware } from "hono/factory";

import type { AppBindings } from "../lib/openapi";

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

export function createAuthMiddleware(auth: AuthInstance) {
  return createMiddleware<AppBindings>(async (c, next) => {
    const sessionData = await auth.api.getSession({
      headers: c.req.raw.headers,
    });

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

    if (sessionData.user.banned) {
      return c.json(
        {
          code: ERROR_CODES.FORBIDDEN,
          message: "Account disabled",
          requestId: c.get("requestId"),
        },
        403,
      );
    }

    c.set("auth", {
      userId: sessionData.user.id,
      sessionId: sessionData.session.id,
      sessionToken: sessionData.session.token,
      username: sessionData.user.username ?? null,
      name: sessionData.user.name,
      email: sessionData.user.email,
      deptId: typeof sessionData.user.deptId === "number" ? sessionData.user.deptId : null,
      impersonatedBy: sessionData.session.impersonatedBy ?? null,
    });

    await next();
    return undefined;
  });
}
