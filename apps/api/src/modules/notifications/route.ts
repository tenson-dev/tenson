import { createRoute } from "@hono/zod-openapi";

import { getRequestPreferences } from "../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import { createNotificationPreferences } from "./preferences";
import {
  listNotificationsQuerySchema,
  listNotificationsResponseSchema,
  markAllNotificationsReadQuerySchema,
  markAllNotificationsReadResponseSchema,
  markNotificationsReadResponseSchema,
  notificationDetailSchema,
  notificationIdParamSchema,
  notificationPreferencesSchema,
  updateNotificationPreferencesSchema,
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
    200: jsonResponse(
      "Marked and remaining unread Notifications",
      markAllNotificationsReadResponseSchema,
    ),
    ...errorResponses(400, 401, 403),
  },
});

const getPreferencesRoute = createRoute({
  method: "get",
  path: "/api/me/notification-preferences",
  tags: ["Notifications"],
  summary: "Get the current User's notification preferences and available topics",
  responses: {
    200: jsonResponse("Notification preferences", notificationPreferencesSchema),
    ...errorResponses(401, 403, 404),
  },
});

const updatePreferencesRoute = createRoute({
  method: "patch",
  path: "/api/me/notification-preferences",
  tags: ["Notifications"],
  summary: "Update the current User's notification preferences",
  request: { body: requiredJsonBody(updateNotificationPreferencesSchema) },
  responses: {
    200: jsonResponse("Updated notification preferences", notificationPreferencesSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

export const notificationsRouteContracts = [
  updatePreferencesRoute,
  getPreferencesRoute,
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

  const preferences = createNotificationPreferences(runtime);
  router.openapi({ ...getPreferencesRoute, middleware: runtime.protect() }, async (c) => {
    return c.json(
      await preferences.get(requireAuthContext(c).userId, getRequestPreferences(c).locale),
      200,
    );
  });

  router.openapi(
    {
      ...updatePreferencesRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        audit: { action: "me:notification-preferences:update", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { userId } = requireAuthContext(c);
      await preferences.update(userId, c.req.valid("json"));
      return c.json(await preferences.get(userId, getRequestPreferences(c).locale), 200);
    },
  );

  router.openapi({ ...listNotificationsRoute, middleware: runtime.protect() }, async (c) => {
    return c.json(await service.list(requireAuthContext(c), c.req.valid("query")), 200);
  });
  router.openapi({ ...getNotificationRoute, middleware: runtime.protect() }, async (c) => {
    return c.json(await service.get(requireAuthContext(c), c.req.valid("param").id), 200);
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
