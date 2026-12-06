import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { toAuthzMeResponseDto } from "../authz/schema";
import { meResponseSchema } from "./schema";

export function createMeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const getCurrentSessionRoute = createRoute({
    method: "get",
    path: "/api/me",
    tags: ["Auth"],
    summary: "Get current authenticated User, Session, and Authorization Snapshot",
    middleware: runtime.protect(),
    responses: {
      200: {
        description: "Authenticated User, Session, and effective Authorization Snapshot",
        content: {
          "application/json": {
            schema: meResponseSchema,
          },
        },
      },
      ...errorResponses(401, 403),
    },
  });

  router.openapi(getCurrentSessionRoute, (c) => {
    const authCtx = requireAuthContext(c);
    const authz = requireAuthzContext(c);

    return c.json(
      {
        userId: authCtx.userId,
        sessionId: authCtx.sessionId,
        username: authCtx.username,
        name: authCtx.name,
        email: authCtx.email,
        deptId: authCtx.deptId,
        impersonatedBy: authCtx.impersonatedBy,
        authz: toAuthzMeResponseDto(authz),
      },
      200,
    );
  });

  return router;
}
