import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware, requireAuthzContext } from "../../middlewares/auth";
import { authzMeResponseSchema } from "./schema";
import type { AuthzService } from "./service";

const getAuthzMeRoute = createRoute({
  method: "get",
  path: "/api/authz/me",
  tags: ["Authz"],
  summary: "Get current authenticated User's effective Authorization Snapshot",
  responses: {
    200: {
      description: "Effective Permissions, Department summary, and Data Scope rules",
      content: {
        "application/json": {
          schema: authzMeResponseSchema,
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

export function createAuthzRoute(auth: AuthInstance, pool: Pool, authzService: AuthzService) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({ auth, pool, authzService });

  router.use("/api/authz/me", authMiddleware);

  router.openapi(getAuthzMeRoute, (c) => {
    const authz = requireAuthzContext(c);

    return c.json(
      {
        userId: authz.userId,
        deptId: authz.deptId,
        deptPath: authz.deptPath,
        deptName: authz.deptName,
        isSuperAdmin: authz.isSuperAdmin,
        roleCodes: authz.roleCodes,
        permissions: authz.permissions,
        dataScopes: authz.dataScopes,
      },
      200,
    );
  });

  return router;
}
