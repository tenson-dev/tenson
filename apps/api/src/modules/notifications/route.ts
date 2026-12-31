import { createRoute } from "@hono/zod-openapi";

import { createOpenAPIApp, errorResponses, jsonResponse } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import {
  listNotificationsQuerySchema,
  listNotificationsResponseSchema,
  markAllNotificationsReadQuerySchema,
  markNotificationsReadResponseSchema,
  notificationDetailSchema,
  notificationIdParamSchema,
} from "./schema";
import { createNotificationService } from "./service";

const listNotificationsRoute = createRoute({
  method: "get",
  path: "/api/notifications",
  tags: ["Notifications"],
  summary: "List the current User's Notifications",
  request: { query: listNotificationsQuerySchema },
  responses: {
    200: jsonResponse(
      "Paginated Notifications with the inbox-wide unread count",
      listNotificationsResponseSchema,
    ),
    ...errorResponses(400, 401, 403),
  },
});

const getNotificationRoute = createRoute({
  method: "get",
  path: "/api/notifications/{id}",
  tags: ["Notifications"],
  summary: "Get a Notification without marking it as read",
  request: { params: notificationIdParamSchema },
  responses: {
    200: jsonResponse("The recipient's Notification snapshot", notificationDetailSchema),
    ...errorResponses(401, 403, 404),
  },
});

const markNotificationReadRoute = createRoute({
  method: "post",
  path: "/api/notifications/{id}/read",
  tags: ["Notifications"],
  summary: "Mark a Notification as read",
  request: { params: notificationIdParamSchema },
  responses: {
    200: jsonResponse("Remaining unread Notifications", markNotificationsReadResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const markAllNotificationsReadRoute = createRoute({
  method: "post",
  path: "/api/notifications/read-all",
  tags: ["Notifications"],
  summary: "Mark all Notifications as read, optionally within one topic group",
  request: { query: markAllNotificationsReadQuerySchema },
  responses: {
    200: jsonResponse("Remaining unread Notifications", markNotificationsReadResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

export const notificationsRouteContracts = [
  listNotificationsRoute,
  getNotificationRoute,
  markNotificationReadRoute,
  markAllNotificationsReadRoute,
];

export function createNotificationsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createNotificationService(
    runtime.db,
    runtime.notifications.topics,
    runtime.eventHub,
  );

  router.openapi({ ...listNotificationsRoute, middleware: runtime.protect() }, async (c) => {
    return c.json(await service.list(requireAuthContext(c).userId, c.req.valid("query")), 200);
  });
  router.openapi({ ...getNotificationRoute, middleware: runtime.protect() }, async (c) => {
    return c.json(await service.get(requireAuthContext(c).userId, c.req.valid("param").id), 200);
  });
  router.openapi(
    {
      ...markNotificationReadRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        audit: { action: "system:notification:read", omitRequestBody: true },
      }),
    },
    async (c) => {
      return c.json(
        await service.markRead(requireAuthContext(c).userId, c.req.valid("param").id),
        200,
      );
    },
  );
  router.openapi(
    {
      ...markAllNotificationsReadRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        audit: { action: "system:notification:read-all", omitRequestBody: true },
      }),
    },
    async (c) => {
      return c.json(
        await service.markAllRead(requireAuthContext(c).userId, c.req.valid("query").group),
        200,
      );
    },
  );
  return router;
}
