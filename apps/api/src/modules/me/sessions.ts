import { createRoute, z } from "@hono/zod-openapi";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext } from "../../middlewares/auth";
import { ownActiveSessionSchema, sessionRevocationResponseSchema } from "../sessions/schema";

const revokeSessionsResponses = {
  200: {
    description: "Number of other Sessions revoked",
    content: { "application/json": { schema: sessionRevocationResponseSchema } },
  },
  ...errorResponses(400, 401, 403, 404),
};

export function createMeSessionsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const sessions = runtime.sessionGovernance;

  const listSessions = createRoute({
    method: "get",
    path: "/api/me/sessions",
    tags: ["Auth"],
    summary: "List the current User's active Sessions",
    middleware: runtime.protect(),
    responses: {
      200: {
        description: "Active Sessions, excluding Impersonation",
        content: {
          "application/json": { schema: z.object({ items: z.array(ownActiveSessionSchema) }) },
        },
      },
      ...errorResponses(401, 403),
    },
  });

  const revokeSession = createRoute({
    method: "delete",
    path: "/api/me/sessions/{sessionId}",
    tags: ["Auth"],
    summary: "Revoke one other Session belonging to the current User",
    middleware: runtime.protect({ blockImpersonation: true, audit: "me:sessions:revoke" }),
    request: { params: z.object({ sessionId: z.string().min(1) }) },
    responses: revokeSessionsResponses,
  });

  const revokeOthers = createRoute({
    method: "post",
    path: "/api/me/sessions/revoke-others",
    tags: ["Auth"],
    summary: "Revoke the current User's other login Sessions",
    middleware: runtime.protect({ blockImpersonation: true, audit: "me:sessions:revoke-others" }),
    responses: revokeSessionsResponses,
  });

  router.openapi(listSessions, async (c) => {
    const items = await sessions.listOwnActiveSessions(requireAuthContext(c));
    return c.json({ items }, 200);
  });
  router.openapi(revokeSession, async (c) => {
    const result = await sessions.revokeOwnSessions(requireAuthContext(c), {
      targetId: c.req.valid("param").sessionId,
      message: "此设备已从账号安全页退出，请重新登录",
    });
    return c.json(result, 200);
  });
  router.openapi(revokeOthers, async (c) => {
    const result = await sessions.revokeOwnSessions(requireAuthContext(c), {
      message: "此设备已从账号安全页退出，请重新登录",
    });
    return c.json(result, 200);
  });

  return router;
}
