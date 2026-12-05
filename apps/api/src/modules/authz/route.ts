import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { authzMeResponseSchema } from "./schema";

export function createAuthzRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const getAuthzMeRoute = createRoute({
    method: "get",
    path: "/api/authz/me",
    tags: ["Authz"],
    summary: "Get current authenticated User's effective Authorization Snapshot",
    middleware: runtime.guard(),
    responses: {
      200: {
        description: "Effective Permissions, Department summary, and Data Scope rules",
        content: {
          "application/json": {
            schema: authzMeResponseSchema,
          },
        },
      },
      ...errorResponses(401, 403),
    },
  });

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
