import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware } from "../../middlewares/auth";
import { currentSessionResponseSchema } from "./schema";

const getCurrentSessionRoute = createRoute({
  method: "get",
  path: "/api/me",
  tags: ["Auth"],
  summary: "Get current authenticated User and Session context",
  responses: {
    200: {
      description: "Authenticated User and Session context",
      content: {
        "application/json": {
          schema: currentSessionResponseSchema,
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

export function createMeRoute(auth: AuthInstance) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware(auth);

  router.use("/api/me", authMiddleware);

  router.openapi(getCurrentSessionRoute, (c) => {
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

    return c.json(
      {
        userId: authCtx.userId,
        sessionId: authCtx.sessionId,
        username: authCtx.username,
        name: authCtx.name,
        email: authCtx.email,
        deptId: authCtx.deptId,
        impersonatedBy: authCtx.impersonatedBy,
      },
      200,
    );
  });

  return router;
}
