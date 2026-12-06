import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../../lib/runtime";
import { setAuditDiff } from "../../../middlewares/audit";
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

export function createOnlineMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createOnlineMonitorService(
    runtime.db,
    runtime.sessionGovernance,
    runtime.eventHub,
  );

  const listOnlineSessionsRoute = createRoute({
    method: "get",
    path: "/api/monitor/online",
    tags: ["Monitor"],
    summary: "Paginated list of active non-expired User Sessions filtered by Data Scope",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_ONLINE_LIST }),
    request: { query: onlineSessionListQuerySchema },
    responses: {
      200: {
        description: "Paginated active Sessions",
        content: { "application/json": { schema: onlineSessionListResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const revokeOnlineSessionRoute = createRoute({
    method: "delete",
    path: "/api/monitor/online/sessions/{sessionId}",
    tags: ["Monitor"],
    summary: "Force-revoke a single active Session and push session.revoked via SSE",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_ONLINE_REVOKE,
      rateTier: "sensitive",
      audit: "monitor:online:revoke-session",
    }),
    request: { params: sessionIdParamSchema },
    responses: {
      200: {
        description: "Session revoked",
        content: { "application/json": { schema: revokeOnlineSessionResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const revokeOnlineUserSessionsRoute = createRoute({
    method: "delete",
    path: "/api/monitor/online/users/{userId}/sessions",
    tags: ["Monitor"],
    summary: "Force-revoke all active Sessions for a target User and push session.revoked via SSE",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_ONLINE_REVOKE,
      rateTier: "sensitive",
      audit: "monitor:online:revoke-user-sessions",
    }),
    request: { params: onlineUserIdParamSchema },
    responses: {
      200: {
        description: "User Sessions revoked",
        content: { "application/json": { schema: revokeOnlineUserSessionsResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  router.openapi(listOnlineSessionsRoute, async (c) => {
    const query = c.req.valid("query");
    const authCtx = requireAuthContext(c);
    const actor = requireAuthzContext(c);
    const result = await service.list(
      {
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        deptId: query.deptId,
        impersonatedOnly: query.impersonatedOnly === "true",
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      },
      actor,
      authCtx.sessionId,
    );
    return c.json(result, 200);
  });

  router.openapi(revokeOnlineSessionRoute, async (c) => {
    const { sessionId } = c.req.valid("param");
    const authCtx = requireAuthContext(c);
    const actor = requireAuthzContext(c);
    const result = await service.revokeSession(
      { sessionId, headers: c.req.raw.headers },
      actor,
      authCtx.sessionId,
      (diff) => setAuditDiff(c, diff),
    );
    return c.json(result, 200);
  });

  router.openapi(revokeOnlineUserSessionsRoute, async (c) => {
    const { userId } = c.req.valid("param");
    const authCtx = requireAuthContext(c);
    const actor = requireAuthzContext(c);
    const result = await service.revokeUserSessions(
      { userId, headers: c.req.raw.headers },
      actor,
      authCtx.sessionId,
      (diff) => setAuditDiff(c, diff),
    );
    return c.json(result, 200);
  });

  return router;
}
