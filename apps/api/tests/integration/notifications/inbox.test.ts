import { schema } from "@tenson/db";
import { getAuditActionModules } from "@tenson/shared";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { listAuditLogsResponseSchema } from "../../../src/modules/logs/schema";
import { notificationDetailSchema } from "../../../src/modules/notifications/schema";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../../support/harness";

const path = "/api/notifications";
const notification = {
  topicKey: "ops.webhook_health",
  eventType: "webhook.health_degraded",
  severity: "warning",
  title: "Webhook health degraded",
  body: "Private report",
  actionUrl: "/system/webhooks",
  dedupeKey: "internal-key",
} as const;

describe("Personal Notification inbox", () => {
  let h: ApiTestHarness;
  let admin: TestSession;
  let reader: TestSession;
  let userId: string;

  beforeAll(async () => {
    h = await createApiTestHarness({
      seed: true,
      notifications: {
        topics: [
          {
            key: "sample.change",
            group: "sample",
            labelKey: "sample.title",
            descriptionKey: "sample.description",
            defaultChannels: [],
          },
        ],
      },
    });
    admin = await h.signIn("admin", "Admin123!");
    const user = await h.createUser({
      username: "reader",
      name: "Reader",
      email: "reader@example.test",
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
    userId = user.id;
    reader = await h.signIn("reader", "Password123!");
  });

  beforeEach(async () => {
    await h.db.delete(schema.sysNotifications);
    await h.db.insert(schema.sysNotifications).values([
      { ...notification, id: "n1", userId, createdAt: new Date("2026-09-01T00:00:00Z") },
      { ...notification, id: "n2", userId, createdAt: new Date("2026-09-02T00:00:00Z") },
      { ...notification, id: "other", userId: h.seeded!.superAdminUserId },
    ]);
  });

  afterAll(async () => h?.dispose());

  async function readAudit(action: string, requestPath: string) {
    const module = getAuditActionModules().find(({ value }) => action.startsWith(value));
    expect(module?.value).toBe("system:notification:");
    const list = await admin.request("/api/logs/audit?action=" + module!.value + "&statusCode=200");
    const { items } = listAuditLogsResponseSchema.parse(await list.json());
    // Admin filters by module prefix, which includes both single and bulk read actions.
    const records = items.filter((item) => item.action === action);
    expect(records).toMatchObject([{ userId, path: requestPath }]);
    return (await admin.request("/api/logs/audit/" + records[0]!.id)).json();
  }

  it("paginates only the signed-in User's Notification summaries, newest first", async () => {
    const response = await reader.request(path + "?page=2&pageSize=1");
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toEqual({
      page: 2,
      pageSize: 1,
      total: 2,
      unreadCount: 2,
      scopedUnreadCount: 2,
      groups: expect.arrayContaining(["ops", "sample"]),
      items: [
        {
          id: "n1",
          topicKey: "ops.webhook_health",
          group: "ops",
          eventType: "webhook.health_degraded",
          severity: "warning",
          title: "Webhook health degraded",
          actionUrl: "/system/webhooks",
          readAt: null,
          createdAt: "2026-09-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("filters by topic group, unread state and literal keywords without changing the inbox badge", async () => {
    const sample = {
      ...notification,
      userId,
      topicKey: "sample.change",
      eventType: "sample.changed",
      title: "Changes",
      body: "100% complete",
    };
    await h.db.insert(schema.sysNotifications).values([
      { ...sample, id: "sample1" },
      { ...sample, id: "sample2", body: "1000 complete" },
      { ...sample, id: "sample3", readAt: new Date() },
    ]);
    const result = await reader.request(path + "?group=sample&unreadOnly=true&keyword=100%25");
    expect(await result.json()).toMatchObject({
      groups: expect.arrayContaining(["sample"]),
      items: [{ id: "sample1", group: "sample" }],
      total: 1,
      unreadCount: 4,
    });
    expect(
      await (await reader.request(path + "?group=sample&keyword=changes")).json(),
    ).toMatchObject({
      total: 3,
      unreadCount: 4,
      scopedUnreadCount: 2,
    });
    expect(await (await reader.request(path + "?group=sample")).json()).toMatchObject({
      total: 3,
      scopedUnreadCount: 2,
    });
    expect(
      await (await reader.request(path + "?group=sample&readStatus=read")).json(),
    ).toMatchObject({
      total: 1,
      items: [{ id: "sample3", group: "sample" }],
      unreadCount: 4,
      scopedUnreadCount: 2,
    });
  });

  it("returns a private snapshot only to its recipient without marking it as read", async () => {
    const detail = path + "/n1";
    expect((await h.app.request(detail)).status).toBe(401);
    expect((await admin.request(detail)).status).toBe(404);
    const response = await reader.request(detail);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      id: "n1",
      title: "Webhook health degraded",
      body: "Private report",
      actionUrl: "/system/webhooks",
      readAt: null,
    });
    expect(data).not.toHaveProperty("dedupeKey");
    expect(data).not.toHaveProperty("userId");
    expect(await (await reader.request(path)).json()).toMatchObject({ unreadCount: 2 });
  });

  it("records the recipient's first read and synchronizes the unread badge across tabs", async () => {
    const detail = path + "/n1";
    const otherTab = await reader.openSseStream();
    try {
      await otherTab.nextRealtimeEvent("connected");
      expect((await admin.json(detail + "/read", "POST")).status).toBe(404);
      const response = await reader.json(detail + "/read", "POST");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ unreadCount: 1 });
      expect((await otherTab.nextRealtimeEvent("notification.read")).payload).toEqual({
        notificationId: "n1",
        all: false,
        unreadCount: 1,
      });
      const first = notificationDetailSchema.parse(await (await reader.request(detail)).json());
      expect(first.readAt).toEqual(expect.any(String));
      const audit = await readAudit("system:notification:read", detail + "/read");
      expect(audit).toHaveProperty("payload", {
        before: { notificationId: "n1", readAt: null },
        after: { notificationId: "n1", readAt: first.readAt },
      });
      expect((await reader.json(detail + "/read", "POST")).status).toBe(200);
      expect(await (await reader.request(detail)).json()).toMatchObject({ readAt: first.readAt });
    } finally {
      await otherTab.close();
    }
  });

  it("marks all unread Notifications in one group or the whole inbox for this User only", async () => {
    await h.db.insert(schema.sysNotifications).values({
      ...notification,
      userId,
      id: "sample",
      topicKey: "sample.change",
      eventType: "sample.changed",
    });
    const otherTab = await reader.openSseStream();
    try {
      await otherTab.nextRealtimeEvent("connected");
      const response = await reader.json(path + "/read-all?group=sample", "POST");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ markedCount: 1, unreadCount: 2 });
      expect((await otherTab.nextRealtimeEvent("notification.read")).payload).toEqual({
        notificationId: null,
        all: true,
        unreadCount: 2,
      });
      expect(
        await (await reader.request(path + "?group=sample&unreadOnly=true")).json(),
      ).toMatchObject({ items: [], unreadCount: 2, scopedUnreadCount: 0 });
      const audit = await readAudit("system:notification:read-all", path + "/read-all");
      expect(audit).toHaveProperty("payload", { meta: { group: "sample", markedCount: 1 } });
      expect(await (await reader.json(path + "/read-all?group=sample", "POST")).json()).toEqual({
        markedCount: 0,
        unreadCount: 2,
      });
      const [noopAudit] = await h.db
        .select({ payload: schema.sysAuditLogs.payload })
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, "system:notification:read-all"))
        .orderBy(desc(schema.sysAuditLogs.id))
        .limit(1);
      expect(noopAudit?.payload).toBeNull();
      expect(await (await reader.json(path + "/read-all", "POST")).json()).toEqual({
        markedCount: 2,
        unreadCount: 0,
      });
      expect((await otherTab.nextRealtimeEvent("notification.read")).payload).toEqual({
        notificationId: null,
        all: true,
        unreadCount: 0,
      });
      expect(await (await admin.request(path)).json()).toMatchObject({ unreadCount: 1 });
    } finally {
      await otherTab.close();
    }
  });

  it("keeps private Notification events and owner counts out of live and replayed Impersonation streams", async () => {
    const operator = await h.signIn("admin", "Admin123!");
    operator.applyResponse(await operator.json("/api/users/" + userId + "/impersonate", "POST"));
    const stream = await operator.openSseStream();
    const first = await stream.nextEvent("connected");
    const created = (topicKey: string) =>
      h.eventHub.publishToUser(userId, {
        type: "notification.created",
        payload: {
          topicKey,
          title: topicKey,
          severity: "info",
          notificationId: topicKey,
          silent: false,
        },
      });
    try {
      await created("agent.automation");
      await reader.json(path + "/n1/read", "POST");
      await created(notification.topicKey);
      expect(await stream.nextChunk()).toMatchObject({
        event: "notification.created",
        data: expect.stringContaining(notification.topicKey),
      });
    } finally {
      await stream.close();
    }
    const replay = await operator.openSseStream(undefined, { "last-event-id": first.id! });
    try {
      await replay.nextEvent("connected");
      expect(await replay.nextChunk()).toMatchObject({
        event: "notification.created",
        data: expect.stringContaining(notification.topicKey),
      });
    } finally {
      await replay.close();
    }
  });

  it("keeps the target User's inbox read-only during Impersonation", async () => {
    await h.db.insert(schema.sysNotifications).values({
      ...notification,
      id: "briefing",
      userId,
      topicKey: "agent.automation",
      eventType: "notice.migrated",
      body: "Confidential briefing",
      actionUrl: "/agent/automations",
    });
    const operator = await h.signIn("admin", "Admin123!");
    const response = operator.applyResponse(
      await operator.json("/api/users/" + userId + "/impersonate", "POST"),
    );
    expect(response.status).toBe(200);
    expect(await (await operator.request(path)).json()).toMatchObject({ total: 2, unreadCount: 2 });
    expect((await operator.request(path + "/n1")).status).toBe(200);
    expect((await operator.request(path + "/briefing")).status).toBe(404);
    expect(await (await operator.request(path + "?keyword=Confidential")).json()).toMatchObject({
      items: [],
      total: 0,
      unreadCount: 2,
    });
    expect(await (await reader.request(path + "/briefing")).json()).toMatchObject({
      body: "Confidential briefing",
    });
    expect((await operator.json(path + "/n1/read", "POST")).status).toBe(403);
    expect((await operator.json(path + "/read-all", "POST")).status).toBe(403);
    expect(await (await reader.request(path)).json()).toMatchObject({ unreadCount: 3 });
  });
});
