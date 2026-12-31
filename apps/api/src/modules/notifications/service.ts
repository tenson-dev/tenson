import { type Database, matchesKeyword, schema } from "@tenson/db";
import { REALTIME_EVENT_TYPES } from "@tenson/shared";
import { and, desc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import type { RealtimeEventHub } from "../events/hub";
import type { CurrentSessionDto } from "../sessions/schema";
import type { NotificationTopic } from "./registry";
import type { listNotificationsQuerySchema } from "./schema";

const notifications = schema.sysNotifications;
const { id, topicKey, eventType, severity, title, actionUrl, readAt, createdAt } = notifications;
const summary = { id, topicKey, eventType, severity, title, actionUrl, readAt, createdAt };

export function createNotificationService(
  db: Database,
  topics: ReadonlyMap<string, NotificationTopic>,
  eventHub: RealtimeEventHub,
) {
  const groupedTopics = Map.groupBy(topics.values(), (topic) => topic.group);

  const privateTopics = [...topics.values()]
    .filter((topic) => topic.ownerOnly)
    .map((topic) => topic.key);

  function visibleTo({ userId, impersonatedBy }: CurrentSessionDto) {
    // 历史简报沿用原主题，迁移后的事件类型不能用来判断可见性。
    return and(
      eq(notifications.userId, userId),
      impersonatedBy ? notInArray(topicKey, privateTopics) : undefined,
    );
  }

  function toItem(row: Pick<typeof notifications.$inferSelect, keyof typeof summary>) {
    return {
      ...row,
      group: topics.get(row.topicKey)?.group ?? null,
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt?.toISOString() ?? null,
    };
  }

  function inGroup(group?: string) {
    if (group === undefined) return undefined;
    return inArray(
      topicKey,
      (groupedTopics.get(group) ?? []).map((topic) => topic.key),
    );
  }

  return {
    async list(
      session: CurrentSessionDto,
      { page, pageSize, keyword, group, unreadOnly }: z.output<typeof listNotificationsQuerySchema>,
    ) {
      const owner = visibleTo(session);
      const filter = and(
        owner,
        inGroup(group),
        matchesKeyword(keyword, title, notifications.body),
        unreadOnly === "true" ? isNull(readAt) : undefined,
      );
      // 入箱与标读可同时发生，分页结果和铃铛未读数要来自同一快照。
      return db.transaction(
        async (tx) => {
          const total = await tx.$count(notifications, filter);
          const unreadCount = await tx.$count(notifications, and(owner, isNull(readAt)));
          const rows = await tx
            .select(summary)
            .from(notifications)
            .where(filter)
            .orderBy(desc(createdAt), desc(id))
            .limit(pageSize)
            .offset((page - 1) * pageSize);
          const items = rows.map(toItem);
          return { items, groups: [...groupedTopics.keys()], total, unreadCount, page, pageSize };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async get(session: CurrentSessionDto, notificationId: string) {
      const [row] = await db
        .select({ ...summary, body: notifications.body })
        .from(notifications)
        .where(and(visibleTo(session), eq(id, notificationId)));
      if (!row) throw DomainError.notFound("errors.notFound");
      return { ...toItem(row), body: row.body };
    },

    async markRead(userId: string, notificationId: string) {
      const owner = eq(notifications.userId, userId);
      const target = and(owner, eq(id, notificationId));
      const now = new Date();
      const { changed, unreadCount } = await db.transaction(async (tx) => {
        // 并发点击只保存第一次的时间。未命中时区分已读和无权访问。
        const { rowCount } = await tx
          .update(notifications)
          .set({ readAt: now })
          .where(and(target, isNull(readAt)));
        if (!rowCount && !(await tx.$count(notifications, target)))
          throw DomainError.notFound("errors.notFound");
        return {
          changed: rowCount,
          unreadCount: await tx.$count(notifications, and(owner, isNull(readAt))),
        };
      });
      if (changed) {
        await recordCommittedAuditDiff({
          before: { notificationId, readAt: null },
          after: { notificationId, readAt: now.toISOString() },
        });
        await eventHub.publishToUser(userId, {
          type: REALTIME_EVENT_TYPES.NOTIFICATION_READ,
          payload: { notificationId, all: false, unreadCount },
        });
      }
      return { unreadCount };
    },

    async markAllRead(userId: string, group?: string) {
      const unread = and(eq(notifications.userId, userId), isNull(readAt));
      const { markedCount, unreadCount } = await db.transaction(async (tx) => {
        const { rowCount } = await tx
          .update(notifications)
          .set({ readAt: new Date() })
          .where(and(unread, inGroup(group)));
        return { markedCount: rowCount, unreadCount: await tx.$count(notifications, unread) };
      });
      await recordCommittedAuditDiff({ meta: { group, markedCount } });
      if (markedCount) {
        await eventHub.publishToUser(userId, {
          type: REALTIME_EVENT_TYPES.NOTIFICATION_READ,
          payload: { notificationId: null, all: true, unreadCount },
        });
      }
      return { unreadCount };
    },
  };
}
