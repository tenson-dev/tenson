import { z } from "@hono/zod-openapi";
import { NOTIFICATION_SEVERITIES } from "@tenson/shared";

import { paginationQueryFields } from "../../lib/http/list-query";

export const notificationIdParamSchema = z.object({ id: z.string() });

export const listNotificationsQuerySchema = z.object({
  ...paginationQueryFields(10),
  group: z.string().trim().min(1).optional(),
  keyword: z.string().optional(),
  unreadOnly: z.enum(["true", "false"]).optional(),
});

export const notificationItemSchema = z
  .object({
    id: z.string(),
    topicKey: z.string(),
    group: z.string().nullable(),
    eventType: z.string(),
    severity: z.enum(NOTIFICATION_SEVERITIES),
    title: z.string(),
    actionUrl: z.string().nullable(),
    readAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("NotificationItem");

export const notificationDetailSchema = notificationItemSchema
  .extend({
    body: z.string(),
  })
  .openapi("NotificationDetail");

export const listNotificationsResponseSchema = z
  .object({
    items: z.array(notificationItemSchema),
    groups: z.array(z.string()),
    total: z.number().int(),
    unreadCount: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListNotificationsResponse");

export const markAllNotificationsReadQuerySchema = listNotificationsQuerySchema.pick({
  group: true,
});

export const markNotificationsReadResponseSchema = z
  .object({
    unreadCount: z.number().int(),
  })
  .openapi("MarkNotificationsReadResponse");
