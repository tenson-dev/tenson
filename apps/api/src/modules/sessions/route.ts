import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware } from "../../middlewares/auth";
import { currentSessionResponseSchema } from "../me/schema";
import { createSessionGovernanceService } from "./service";

const stopImpersonatingRoute = createRoute({
  method: "post",
  path: "/api/sessions/stop-impersonating",
  tags: ["Sessions"],
  summary: "Stop active Impersonation and restore original operator Session",
  responses: {
    200: {
      description: "Impersonation stopped and original Session restored",
      content: {
        "application/json": {
          schema: currentSessionResponseSchema,
        },
      },
    },
    400: {
      description: "Current Session is not impersonating any User",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    401: {
      description: "Unauthenticated",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    403: {
      description: "User disabled",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

export function createSessionsRoute(auth: AuthInstance) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware(auth);
  const sessionGovernance = createSessionGovernanceService(auth);

  router.use("/api/sessions/stop-impersonating", authMiddleware);

  router.openapi(stopImpersonatingRoute, async (c) => {
    const authCtx = c.get("auth");
    if (!authCtx) {
      return c.json(
        {
          code: ERROR_CODES.UNAUTHORIZED,
          message: "Unauthorized",
          requestId: c.get("requestId"),
        },
        401,
      );
    }

    if (!authCtx.impersonatedBy) {
      return c.json(
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Current session is not impersonating any user",
          requestId: c.get("requestId"),
        },
        400,
      );
    }

    let restored: Awaited<ReturnType<typeof sessionGovernance.stopImpersonating>>;
    try {
      restored = await sessionGovernance.stopImpersonating({
        headers: c.req.raw.headers,
      });
    } catch {
      return c.json(
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Unable to restore original operator session",
          requestId: c.get("requestId"),
        },
        400,
      );
    }

    for (const cookie of restored.setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }

    const restoredUser = restored.user as {
      id: string;
      username?: string | null;
      name: string;
      email: string;
      deptId?: number | null;
    };
    const restoredSession = restored.session as {
      id: string;
      impersonatedBy?: string | null;
    };

    return c.json(
      {
        userId: restoredUser.id,
        sessionId: restoredSession.id,
        username: restoredUser.username ?? null,
        name: restoredUser.name,
        email: restoredUser.email,
        deptId: typeof restoredUser.deptId === "number" ? restoredUser.deptId : null,
        impersonatedBy: restoredSession.impersonatedBy ?? null,
      },
      200,
    );
  });

  return router;
}
