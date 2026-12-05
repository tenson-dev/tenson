import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware, requireAuthContext } from "../../middlewares/auth";
import type { AuthzService } from "../authz/service";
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

export function createMeRoute(auth: AuthInstance, pool: Pool, authzService?: AuthzService) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({ auth, pool, authzService });

  router.use("/api/me", authMiddleware);

  router.openapi(getCurrentSessionRoute, (c) => {
    const authCtx = requireAuthContext(c);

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
