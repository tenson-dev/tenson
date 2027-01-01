import { schema } from "@tenson/db";
import type { Locale } from "@tenson/shared/i18n";
import { defaultTimezoneSetting } from "@tenson/shared/settings";
import { and, eq, getTableColumns, isNull } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import type { ApiRuntime } from "../../lib/runtime/api";
import { recordAuditDiff } from "../../middlewares/audit";
import type { NotificationTopic } from "./registry";
import type { updateNotificationPreferencesSchema } from "./schema";

const preferences = schema.sysUserNotificationPreferences;
const { userId: _userId, updatedAt: _updatedAt, ...fields } = getTableColumns(preferences);
type Preferences = Omit<typeof preferences.$inferSelect, "userId" | "updatedAt">;
export const defaultNotificationPreferences: Preferences = {
  channelOverrides: {},
  topicOverrides: {},
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
};

export function topicChannel(topic: NotificationTopic, key: string, values: Preferences) {
  const subscribed = topic.defaultChannels.includes(key);
  if (topic.mandatory) return { key, enabled: subscribed, effective: subscribed };
  const enabled = values.topicOverrides[topic.key]?.[key] ?? subscribed;
  return { key, enabled, effective: enabled && (values.channelOverrides[key] ?? true) };
}

export function createNotificationPreferences({
  db,
  notifications,
  settings,
}: Pick<ApiRuntime, "db" | "notifications" | "settings">) {
  const users = schema.sysUsers;
  function checkChannels(overrides: Record<string, boolean>) {
    for (const key of Object.keys(overrides)) {
      if (!notifications.channels.has(key))
        throw DomainError.badRequest("errors.invalidNotificationPreference");
    }
  }
  const groups = Map.groupBy(notifications.topics.values(), (topic) => topic.group);
  return {
    async update(userId: string, patch: z.output<typeof updateNotificationPreferencesSchema>) {
      if (patch.channelOverrides) checkChannels(patch.channelOverrides);
      for (const [key, overrides] of Object.entries(patch.topicOverrides ?? {})) {
        const topic = notifications.topics.get(key);
        if (!topic || topic.mandatory)
          throw DomainError.badRequest("errors.invalidNotificationPreference");
        checkChannels(overrides);
      }
      const diff = await db.transaction(async (tx) => {
        // 首次写入时还没有偏好记录。按用户串行合并，保证不同设备的部分修改及审计前值一致。
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, userId), isNull(users.deletedAt)))
          .for("update");
        if (!user) throw DomainError.notFound("errors.userNotFound");
        const [saved] = await tx
          .select(fields)
          .from(preferences)
          .where(eq(preferences.userId, userId));
        const before = saved ?? defaultNotificationPreferences;
        const topicOverrides = { ...before.topicOverrides };
        for (const [key, channels] of Object.entries(patch.topicOverrides ?? {})) {
          topicOverrides[key] = { ...topicOverrides[key], ...channels };
        }
        const after = {
          channelOverrides: { ...before.channelOverrides, ...patch.channelOverrides },
          topicOverrides,
          quietHoursEnabled: patch.quietHoursEnabled ?? before.quietHoursEnabled,
          quietHoursStart: patch.quietHoursStart ?? before.quietHoursStart,
          quietHoursEnd: patch.quietHoursEnd ?? before.quietHoursEnd,
        };
        await tx
          .insert(preferences)
          .values({ userId, ...after })
          .onConflictDoUpdate({
            target: preferences.userId,
            set: { ...after, updatedAt: new Date() },
          });
        return { before, after };
      });
      recordAuditDiff(diff);
    },
    async get(userId: string, locale: Locale) {
      const [user] = await db
        .select({ timezone: users.timezone, preferences })
        .from(users)
        .leftJoin(preferences, eq(preferences.userId, users.id))
        .where(and(eq(users.id, userId), isNull(users.deletedAt)));
      if (!user) throw DomainError.notFound("errors.userNotFound");
      const { timezone, preferences: saved } = user;
      const values = saved ?? defaultNotificationPreferences;
      const t = createApiTranslator(locale);
      const translate = (key: string) => t(key as Parameters<typeof t>[0]);
      const channels = Array.from(notifications.channels.values(), ({ key, labelKey }) => ({
        key,
        label: translate(labelKey),
        enabled: values.channelOverrides[key] ?? true,
      }));
      return {
        timezone: timezone ?? (await settings.get(defaultTimezoneSetting)),
        usesDefaultTimezone: timezone === null,
        quietHoursEnabled: values.quietHoursEnabled,
        quietHoursStart: values.quietHoursStart,
        quietHoursEnd: values.quietHoursEnd,
        channels,
        groups: Array.from(groups, ([key, topics]) => ({
          key,
          topics: topics.map((topic) => ({
            key: topic.key,
            label: translate(topic.labelKey),
            description: translate(topic.descriptionKey),
            mandatory: topic.mandatory ?? false,
            channels: channels.map((channel) => topicChannel(topic, channel.key, values)),
          })),
        })),
      };
    },
  };
}
