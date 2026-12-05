import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext } from "../../middlewares/auth";
import { currentSessionResponseSchema } from "./schema";

export function createMeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const getCurrentSessionRoute = createRoute({
    method: "get",
    path: "/api/me",
    tags: ["Auth"],
    summary: "Get current authenticated User and Session context",
    middleware: runtime.guard(),
    responses: {
      200: {
        description: "Authenticated User and Session context",
        content: {
          "application/json": {
            schema: currentSessionResponseSchema,
          },
        },
      },
      ...errorResponses(401, 403),
    },
  });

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
