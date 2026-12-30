import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthContext, requireAuthzContext } from "../../../middlewares/auth";
import {
  onlineSessionListQuerySchema,
  onlineSessionListResponseSchema,
  onlineUserIdParamSchema,
  revokeOnlineSessionResponseSchema,
  revokeOnlineUserSessionsResponseSchema,
  sessionIdParamSchema,
} from "./schema";
import { createOnlineMonitorService } from "./service";

const listOnlineSessionsRoute = createRoute({
  method: "get",
  path: "/api/monitor/online",
  tags: ["Monitor"],
  summary: "List online users",
  description: "Paginated list of active non-expired User Sessions filtered by Data Scope",
  request: { query: onlineSessionListQuerySchema },
  responses: {
    200: jsonResponse("Paginated active Sessions", onlineSessionListResponseSchema),
    ...errorResponses(401, 403),
  },
});

const revokeOnlineSessionRoute = createRoute({
  method: "delete",
  path: "/api/monitor/online/sessions/{sessionId}",
  tags: ["Monitor"],
  summary: "Revoke online session",
  description: "Force-revoke a single active Session and push session.revoked via SSE",
  request: { params: sessionIdParamSchema },
  responses: {
    200: jsonResponse("Session revoked", revokeOnlineSessionResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const revokeOnlineUserSessionsRoute = createRoute({
  method: "delete",
  path: "/api/monitor/online/users/{userId}/sessions",
  tags: ["Monitor"],
  summary: "Revoke user sessions",
  description:
    "Force-revoke all active Sessions for a target User and push session.revoked via SSE",
  request: { params: onlineUserIdParamSchema },
  responses: {
    200: jsonResponse("User Sessions revoked", revokeOnlineUserSessionsResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

export const onlineMonitorRouteContracts = [
  listOnlineSessionsRoute,
  revokeOnlineSessionRoute,
  revokeOnlineUserSessionsRoute,
];

export function createOnlineMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createOnlineMonitorService(runtime.db, runtime.sessionGovernance);

  router.openapi(
    {
      ...listOnlineSessionsRoute,
      middleware: runtime.protect({
        cookieOnly: true,
        permission: PERMISSIONS.MONITOR_ONLINE_LIST,
      }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const authCtx = requireAuthContext(c);
      const actor = requireAuthzContext(c);
      const result = await service.list(
        {
          ...query,
          impersonatedOnly: query.impersonatedOnly === "true",
        },
        actor,
        authCtx.sessionId,
      );
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...revokeOnlineSessionRoute,
      middleware: runtime.protect({
        cookieOnly: true,
        permission: PERMISSIONS.MONITOR_ONLINE_REVOKE,
        rateTier: "sensitive",
        audit: "monitor:online:revoke-session",
      }),
    },
    async (c) => {
      const { sessionId } = c.req.valid("param");
      const authCtx = requireAuthContext(c);
      const actor = requireAuthzContext(c);
      const result = await service.revokeSession({ sessionId }, actor, authCtx.sessionId);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...revokeOnlineUserSessionsRoute,
      middleware: runtime.protect({
        cookieOnly: true,
        permission: PERMISSIONS.MONITOR_ONLINE_REVOKE,
        rateTier: "sensitive",
        audit: "monitor:online:revoke-user-sessions",
      }),
    },
    async (c) => {
      const { userId } = c.req.valid("param");
      const authCtx = requireAuthContext(c);
      const actor = requireAuthzContext(c);
      const result = await service.revokeUserSessions({ userId }, actor, authCtx.sessionId);
      return c.json(result, 200);
    },
  );

  return router;
}
