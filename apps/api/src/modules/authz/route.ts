import { createRoute } from "@hono/zod-openapi";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { authzMeResponseSchema, toAuthzMeResponseDto } from "./schema";

const getAuthzMeRoute = createRoute({
  method: "get",
  path: "/api/authz/me",
  tags: ["Authz"],
  summary: "Get current authenticated User's effective Authorization Snapshot",
  responses: {
    200: jsonResponse(
      "Effective Permissions, Department summary, and Data Scope rules",
      authzMeResponseSchema,
    ),
    ...errorResponses(401, 403),
  },
});

export const authzRouteContracts = [getAuthzMeRoute];

export function createAuthzRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  router.openapi({ ...getAuthzMeRoute, middleware: runtime.protect() }, (c) => {
    const authz = requireAuthzContext(c);

    return c.json(toAuthzMeResponseDto(authz), 200);
  });

  return router;
}
