import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { diagnoseAccess, searchDiagnosisUsers } from "./diagnosis";
import {
  diagnosisSearchSchema,
  diagnosisUsersSchema,
  diagnosisQuerySchema,
  accessDiagnosisSchema,
  authzMeResponseSchema,
  toAuthzMeResponseDto,
} from "./schema";

const getAuthzMeRoute = createRoute({
  method: "get",
  path: "/api/authz/me",
  tags: ["Authz"],
  summary: "Get current authorization",
  description: "Get current authenticated User's effective Authorization Snapshot",
  responses: {
    200: jsonResponse(
      "Effective Permissions, Department summary, and Data Scope rules",
      authzMeResponseSchema,
    ),
    ...errorResponses(401, 403),
  },
});

const searchUsersRoute = createRoute({
  method: "get",
  path: "/api/authz/diagnosis/users",
  tags: ["Authz"],
  summary: "Search diagnosis users",
  description: "Search Users in scope for Access Diagnosis",
  request: { query: diagnosisSearchSchema },
  responses: {
    200: jsonResponse("Visible Users", diagnosisUsersSchema),
    ...errorResponses(400, 401, 403),
  },
});
const diagnosisRoute = createRoute({
  method: "get",
  path: "/api/authz/diagnosis",
  tags: ["Authz"],
  summary: "Diagnose access",
  description: "Explain effective Permissions and Data Scope",
  request: { query: diagnosisQuerySchema },
  responses: {
    200: jsonResponse("Access Diagnosis", accessDiagnosisSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});
export const authzRouteContracts = [getAuthzMeRoute, searchUsersRoute, diagnosisRoute];

export function createAuthzRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  router.openapi({ ...getAuthzMeRoute, middleware: runtime.protect() }, (c) => {
    const authz = requireAuthzContext(c);

    return c.json(toAuthzMeResponseDto(authz), 200);
  });

  const policy = { permission: PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE };
  router.openapi({ ...searchUsersRoute, middleware: runtime.protect(policy) }, async (c) => {
    return c.json(
      await searchDiagnosisUsers(runtime.db, requireAuthzContext(c), c.req.valid("query").keyword),
      200,
    );
  });
  router.openapi({ ...diagnosisRoute, middleware: runtime.protect(policy) }, async (c) => {
    const result = await diagnoseAccess(
      runtime.db,
      requireAuthzContext(c),
      Boolean(c.get("auth")?.impersonatedBy),
      c.req.valid("query"),
      runtime.authzService.permissionCodes,
    );
    return c.json(result, 200);
  });
  return router;
}
