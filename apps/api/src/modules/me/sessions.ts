import { createRoute, z } from "@hono/zod-openapi";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import { ownActiveSessionSchema, sessionRevocationResponseSchema } from "../sessions/schema";

const revokeSessionsResponses = {
  200: jsonResponse("Number of other Sessions revoked", sessionRevocationResponseSchema),
  ...errorResponses(400, 401, 403, 404),
};

const listSessions = createRoute({
  method: "get",
  path: "/api/me/sessions",
  tags: ["Auth"],
  summary: "List active sessions",
  description: "List the current User's active Sessions",
  responses: {
    200: jsonResponse(
      "Active Sessions, excluding Impersonation",
      z.object({ items: z.array(ownActiveSessionSchema) }),
    ),
    ...errorResponses(401, 403),
  },
});

const revokeSession = createRoute({
  method: "delete",
  path: "/api/me/sessions/{sessionId}",
  tags: ["Auth"],
  summary: "Revoke session",
  description: "Revoke one other Session belonging to the current User",
  request: { params: z.object({ sessionId: z.string().min(1) }) },
  responses: revokeSessionsResponses,
});

const revokeOthers = createRoute({
  method: "post",
  path: "/api/me/sessions/revoke-others",
  tags: ["Auth"],
  summary: "Revoke other sessions",
  description: "Revoke the current User's other login Sessions",
  responses: revokeSessionsResponses,
});

export const meSessionsRouteContracts = [listSessions, revokeSession, revokeOthers];

export function createMeSessionsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const sessions = runtime.sessionGovernance;

  router.openapi({ ...listSessions, middleware: runtime.protect() }, async (c) => {
    const items = await sessions.listOwnActiveSessions(requireAuthContext(c));
    return c.json({ items }, 200);
  });
  router.openapi(
    {
      ...revokeSession,
      middleware: runtime.protect({ blockImpersonation: true, audit: "me:sessions:revoke" }),
    },
    async (c) => {
      const result = await sessions.revokeOwnSessions(requireAuthContext(c), {
        targetId: c.req.valid("param").sessionId,
      });
      return c.json(result, 200);
    },
  );
  router.openapi(
    {
      ...revokeOthers,
      middleware: runtime.protect({ blockImpersonation: true, audit: "me:sessions:revoke-others" }),
    },
    async (c) => {
      const result = await sessions.revokeOwnSessions(requireAuthContext(c), {});
      return c.json(result, 200);
    },
  );

  return router;
}
