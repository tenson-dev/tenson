import { schema } from "@tenson/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineDomainEvent } from "../../../src/modules/domain-events";
import { defineNotification } from "../../../src/modules/notifications";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const path = "/api/me/notification-preferences";

function sampleNotification(type: string, topicKey: string) {
  const event = defineDomainEvent({
    type,
    group: "sample",
    labelKey: "webhookAlert.title",
    descriptionKey: "webhookAlert.description",
    webhookSubscribable: false,
    payloadSchema: z.object({ userId: z.string() }),
  });
  return defineNotification({
    event,
    topicKey,
    severity: "info",
    recipients: ({ userId }) => [userId],
    render: () => ({ title: type, body: "Private message" }),
  });
}

const report = sampleNotification("sample.report", "sample.reports");
const critical = sampleNotification("sample.critical", "security.critical");
const quiet = sampleNotification("sample.quiet", "sample.suppressed");
const change = sampleNotification("sample.changed", "ops.webhook_health");

describe("User notification preferences", () => {
  let h: ApiTestHarness;
  let reader: TestSession;
  let userId: string;
  const mail: string[] = [];
  beforeAll(async () => {
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [change.event, quiet.event, critical.event, report.event],
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          mail.push(message.subject);
          return { provider: "smtp", degraded: false, delivered: true };
        },
      },
      notifications: {
        now: () => new Date("2026-03-08T06:59:58Z"),
        definitions: [change, quiet, critical, report],
        topics: [
          {
            key: report.topicKey,
            group: "ops",
            labelKey: "webhookAlert.title",
            descriptionKey: "webhookAlert.description",
            defaultChannels: ["in_app"],
          },
          {
            key: quiet.topicKey,
            group: "ops",
            labelKey: "webhookAlert.title",
            descriptionKey: "webhookAlert.description",
            defaultChannels: ["in_app", "email"],
            quietHoursPolicy: "suppress",
          },
        ],
      },
    });
    await h.notifications.startWorker().waitUntilReady();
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
  afterAll(async () => h?.dispose());

  it("lists localized channels and grouped topics using the system Time Zone until one is fixed", async () => {
    expect((await h.app.request(path)).status).toBe(401);
    const response = await reader.request(path, {
      headers: { "accept-language": "zh-CN", "x-timezone": "Europe/Paris" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      timezone: "Asia/Shanghai",
      usesDefaultTimezone: true,
      quietHoursEnabled: false,
      channels: expect.arrayContaining([
        { key: "in_app", label: "站内通知", enabled: true },
        { key: "email", label: "邮件", enabled: true },
      ]),
      groups: expect.arrayContaining([
        expect.objectContaining({
          key: "ops",
          topics: expect.arrayContaining([
            expect.objectContaining({
              key: "ops.webhook_health",
              label: "Webhook 健康告警",
              mandatory: false,
            }),
          ]),
        }),
        expect.objectContaining({
          key: "security",
          topics: expect.arrayContaining([
            expect.objectContaining({
              key: "security.critical",
              mandatory: true,
            }),
          ]),
        }),
      ]),
    });
    await reader.json("/api/me/preferences", "PATCH", { timezone: "America/New_York" });
    expect(await (await reader.request(path)).json()).toMatchObject({
      timezone: "America/New_York",
      usesDefaultTimezone: false,
    });
  });

  it("persists each level independently and audits the signed-in User's changes", async () => {
    const first = await reader.json(path, "PATCH", {
      channelOverrides: { email: false },
      quietHoursEnabled: true,
      quietHoursStart: "23:30",
      quietHoursEnd: "06:45",
    });
    expect(first.status).toBe(200);
    const next = await reader.json(path, "PATCH", {
      topicOverrides: { "ops.webhook_health": { in_app: false, email: true } },
    });
    expect(next.status).toBe(200);
    expect(await (await reader.request(path)).json()).toMatchObject({
      quietHoursEnabled: true,
      quietHoursStart: "23:30",
      quietHoursEnd: "06:45",
      channels: expect.arrayContaining([expect.objectContaining({ key: "email", enabled: false })]),
      groups: expect.arrayContaining([
        expect.objectContaining({
          key: "ops",
          topics: expect.arrayContaining([
            expect.objectContaining({
              key: "ops.webhook_health",
              channels: [
                { key: "in_app", enabled: false, effective: false },
                { key: "email", enabled: true, effective: false },
              ],
            }),
          ]),
        }),
      ]),
    });
    const operator = await h.signIn("admin", "Admin123!");
    const audit = await operator.request(
      "/api/logs/audit?action=me:notification-preferences:update",
    );
    expect(await audit.json()).toMatchObject({
      items: [
        { userId, path, statusCode: 200 },
        { userId, path, statusCode: 200 },
      ],
    });
    expect(await (await operator.request(path)).json()).toMatchObject({ quietHoursEnabled: false });
  });

  it("rejects invalid daily times and changes to mandatory or unregistered keys", async () => {
    for (const patch of [
      { quietHoursStart: "24:00" },
      { quietHoursEnd: "8:00" },
      { quietHoursEnd: "08:00:00" },
      { channelOverrides: { unknown: false } },
      { topicOverrides: { "ops.webhook_health": { unknown: true } } },
      { topicOverrides: { "unknown.topic": { email: false } } },
      { topicOverrides: { "security.critical": { email: false } } },
    ]) {
      expect((await reader.json(path, "PATCH", patch)).status).toBe(400);
    }
  });

  it("keeps the target User's notification preferences read-only during Impersonation", async () => {
    const operator = await h.signIn("admin", "Admin123!");
    operator.applyResponse(await operator.json("/api/users/" + userId + "/impersonate", "POST"));
    expect((await operator.request(path)).status).toBe(200);
    expect((await operator.json(path, "PATCH", { quietHoursEnabled: false })).status).toBe(403);
  });

  it("skips both globally and individually disabled channels without storing a payload", async () => {
    await reader.json(path, "PATCH", {
      channelOverrides: { email: false, in_app: true },
      topicOverrides: { "ops.webhook_health": { email: true, in_app: false } },
    });
    await h.domainEventBus.publish(change.event.type, { userId });
    expect(await (await reader.request("/api/notifications")).json()).toMatchObject({ total: 0 });
    const d = schema.sysNotificationDeliveries;
    const rows = await h.db
      .select({ channel: d.channel, status: d.status, payload: d.payloadEncrypted })
      .from(d)
      .where(eq(d.eventType, change.event.type))
      .orderBy(d.channel);
    expect(rows).toEqual([
      { channel: "email", status: "skipped_preference", payload: null },
      { channel: "in_app", status: "skipped_preference", payload: null },
    ]);
  });

  it("updates the inbox silently and suppresses outbound messages in the fixed Time Zone", async () => {
    await reader.json("/api/me/preferences", "PATCH", { timezone: "America/New_York" });
    await reader.json(path, "PATCH", {
      channelOverrides: { email: true, in_app: true },
      quietHoursEnabled: true,
      quietHoursStart: "22:00",
      quietHoursEnd: "03:00",
    });
    const events = await reader.openSseStream();
    try {
      await events.nextRealtimeEvent("connected");
      await h.domainEventBus.publish(quiet.event.type, { userId });
      expect((await events.nextRealtimeEvent("notification.created")).payload).toMatchObject({
        topicKey: quiet.topicKey,
        silent: true,
      });
      expect(
        await (await reader.request("/api/notifications?keyword=sample.quiet")).json(),
      ).toMatchObject({
        total: 1,
        items: [{ readAt: null }],
      });
      const d = schema.sysNotificationDeliveries;
      const rows = await h.db
        .select({ channel: d.channel, status: d.status, payload: d.payloadEncrypted })
        .from(d)
        .where(eq(d.eventType, quiet.event.type))
        .orderBy(d.channel);
      expect(rows).toEqual([
        { channel: "email", status: "skipped_quiet_hours", payload: null },
        { channel: "in_app", status: "delivered", payload: null },
      ]);
    } finally {
      await events.close();
    }
  });

  it("delivers critical security notifications immediately despite disabled channels and quiet hours", async () => {
    await reader.json("/api/me/preferences", "PATCH", { timezone: "America/New_York" });
    await reader.json(path, "PATCH", {
      channelOverrides: { email: false, in_app: false },
      quietHoursEnabled: true,
      quietHoursStart: "22:00",
      quietHoursEnd: "08:00",
    });
    const events = await reader.openSseStream();
    try {
      await events.nextRealtimeEvent("connected");
      await h.domainEventBus.publish(critical.event.type, { userId });
      expect((await events.nextRealtimeEvent("notification.created")).payload).toMatchObject({
        topicKey: "security.critical",
        silent: false,
      });
      await waitForCondition(() => mail.some((subject) => subject.includes(critical.event.type)));
    } finally {
      await events.close();
    }
  });

  it("defers an opted-in email until quiet hours end and clears the ciphertext after delivery", async () => {
    await reader.json("/api/me/preferences", "PATCH", { timezone: "America/New_York" });
    await reader.json(path, "PATCH", {
      channelOverrides: { email: true, in_app: false },
      topicOverrides: { [report.topicKey]: { email: true } },
      quietHoursEnabled: true,
      quietHoursStart: "22:00",
      quietHoursEnd: "03:00",
    });
    await h.domainEventBus.publish(report.event.type, { userId });
    const d = schema.sysNotificationDeliveries;
    const readEmail = async () =>
      (await h.db.select().from(d).where(eq(d.eventType, report.event.type))).find(
        (row) => row.channel === "email",
      );
    const deferred = await readEmail();
    expect(deferred).toMatchObject({
      status: "deferred",
      notificationId: null,
      attempts: 0,
      payloadEncrypted: expect.any(String),
      nextAttemptAt: expect.any(Date),
    });
    const jobs = await h.notifications.queue.getQueue().getDelayed();
    expect(jobs.map((job) => job.data)).toEqual([{ deliveryId: deferred!.id }]);
    expect(mail.some((subject) => subject.includes(report.event.type))).toBe(false);
    await waitForCondition(() => mail.some((subject) => subject.includes(report.event.type)), 8000);
    await expect
      .poll(readEmail)
      .toMatchObject({ status: "delivered", payloadEncrypted: null, attempts: 1 });
  });
});

it("rejects a preference change if the User is archived while the request waits for the lock", async ({
  onTestFinished,
}) => {
  const h = await createApiTestHarness({ seed: true });
  onTestFinished(() => h.dispose());
  const { id } = await h.createUser({
    username: "departing",
    name: "Departing",
    email: "departing@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const session = await h.signIn("departing", "Password123!");
  let request: Promise<Response>;
  await h.db.transaction(async (tx) => {
    await tx
      .update(schema.sysUsers)
      .set({ deletedAt: new Date(), banned: true })
      .where(eq(schema.sysUsers.id, id));
    request = session.json(path, "PATCH", { quietHoursEnabled: true });
    await waitForCondition(async () => {
      const waiters = await tx.execute(sql`select 1 from pg_stat_activity
        where datname = current_database() and pg_backend_pid() = any(pg_blocking_pids(pid))`);
      return waiters.rows.length > 0;
    });
  });
  expect((await request!).status).toBe(404);
  const preferences = schema.sysUserNotificationPreferences;
  expect(await h.db.$count(preferences, eq(preferences.userId, id))).toBe(0);
});
