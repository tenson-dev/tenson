import { z } from "@hono/zod-openapi";
import { NOTIFICATION_SEVERITIES, quietHoursTimeSchema, validationMessage } from "@tenson/shared";

import { paginationQueryFields } from "../../lib/http/list-query";

export const notificationIdParamSchema = z.object({ id: z.string() });

export const listNotificationsQuerySchema = z.object({
  ...paginationQueryFields(10),
  group: z.string().trim().min(1).optional(),
  keyword: z.string().optional(),
  unreadOnly: z.enum(["true", "false"]).optional(),
  readStatus: z.enum(["unread", "read"]).optional(),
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
    scopedUnreadCount: z.number().int(),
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

export const markAllNotificationsReadResponseSchema = markNotificationsReadResponseSchema
  .extend({
    markedCount: z.number().int(),
  })
  .openapi("MarkAllNotificationsReadResponse");

const channelPreference = z.object({ key: z.string(), enabled: z.boolean() });
const topicPreference = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string(),
  mandatory: z.boolean(),
  channels: z.array(channelPreference.extend({ effective: z.boolean() })),
});

export const notificationPreferencesSchema = z
  .object({
    channels: z.array(channelPreference.extend({ label: z.string() })),
    groups: z.array(z.object({ key: z.string(), topics: z.array(topicPreference) })),
    quietHoursEnabled: z.boolean(),
    quietHoursStart: quietHoursTimeSchema,
    quietHoursEnd: quietHoursTimeSchema,
    timezone: z.string(),
    usesDefaultTimezone: z.boolean(),
  })
  .openapi("NotificationPreferences");

const channelOverrides = z.record(z.string(), z.boolean());
export const updateNotificationPreferencesSchema = z
  .strictObject({
    channelOverrides,
    topicOverrides: z.record(z.string(), channelOverrides),
    quietHoursEnabled: z.boolean(),
    quietHoursStart: quietHoursTimeSchema,
    quietHoursEnd: quietHoursTimeSchema,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, {
    error: validationMessage("validation.preferencesRequired"),
  })
  .openapi("UpdateNotificationPreferences");
