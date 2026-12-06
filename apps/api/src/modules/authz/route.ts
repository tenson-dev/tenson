import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { authzMeResponseSchema, toAuthzMeResponseDto } from "./schema";

export function createAuthzRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const getAuthzMeRoute = createRoute({
    method: "get",
    path: "/api/authz/me",
    tags: ["Authz"],
    summary: "Get current authenticated User's effective Authorization Snapshot",
    middleware: runtime.protect(),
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

    return c.json(toAuthzMeResponseDto(authz), 200);
  });

  return router;
}
