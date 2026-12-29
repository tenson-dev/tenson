import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, REALTIME_EVENT_TYPES } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineDomainEvent } from "../../../src/modules/domain-events";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const deliveries = schema.sysWebhookDeliveries;
const subscriptions = schema.sysWebhookSubscriptions;
const url = "https://192.0.2.1/receive";
const batch = "/api/webhooks/deliveries/batch-replay";
const sample = defineDomainEvent({
  type: "sample.changed",
  group: "sample",
  labelKey: "domainEvents.user.updated.label",
  descriptionKey: "domainEvents.user.updated.description",
  payloadSchema: z.strictObject({ value: z.int() }),
});

async function subscribe(admin: TestSession, events = ["user.deleted"], enabled = true) {
  const res = await admin.json("/api/webhooks", "POST", {
    name: "Delivery target",
    url,
    events,
    enabled,
    maxAttempts: 2,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

describe("Domain Event subscriptions and Outbound Webhook operations", () => {
  let h: ApiTestHarness;
  afterEach(async () => {
    await h?.dispose();
  });
  it("projects the live registry, validates writes and filters, and preserves retired names", async () => {
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [sample],
      webhooks: { urlValidation: { allowPrivateTargets: true } },
    });
    const admin = await h.signIn("admin", "Admin123!");
    h.domainEventBus.registry.register({
      ...sample,
      type: "sample.internal",
      webhookSubscribable: false,
    });
    for (const [locale, label, userGroupLabel] of [
      ["en-US", "User updated", "Users"],
      ["zh-CN", "用户已更新", "用户"],
      ["ja-JP", "ユーザー更新", "ユーザー"],
    ] as const) {
      const res = await admin.request("/api/webhooks/events", {
        headers: { "accept-language": locale },
      });
      expect(await res.json()).toMatchObject({
        groups: expect.arrayContaining([
          {
            group: "sample",
            label: "sample",
            events: [expect.objectContaining({ type: sample.type, label })],
          },
          expect.objectContaining({ group: "user", label: userGroupLabel }),
        ]),
      });
    }
    const id = await subscribe(admin, [sample.type]);
    for (const event of ["sample.retired", "sample.internal", "webhook.test"]) {
      expect(
        (await admin.json("/api/webhooks", "POST", { url, name: "Bad", events: [event] })).status,
      ).toBe(400);
      expect((await admin.json(`/api/webhooks/${id}`, "PATCH", { events: [event] })).status).toBe(
        400,
      );
    }
    await h.domainEventBus.publish(sample.type, { value: 10 });
    const list = await admin.request("/api/webhooks/deliveries?eventType=sample.changed");
    expect(await list.json()).toMatchObject({ total: 1, items: [{ eventType: sample.type }] });
    expect((await admin.request("/api/webhooks/deliveries?eventType=webhook.test")).status).toBe(
      200,
    );
    expect((await admin.request("/api/webhooks/deliveries?eventType=sample.retired")).status).toBe(
      400,
    );
    await h.db
      .update(subscriptions)
      .set({ events: ["sample.retired"] })
      .where(eq(subscriptions.id, id));
    expect(await (await admin.request("/api/webhooks")).json()).toMatchObject({
      items: [{ events: ["sample.retired"] }],
    });
    expect(
      (await admin.json(`/api/webhooks/${id}`, "PATCH", { events: [sample.type] })).status,
    ).toBe(200);
  });

  it("publishes Service Account creation and Department moves after commit even when a subscriber fails", async () => {
    h = await createApiTestHarness({ seed: true });
    const admin = await h.signIn("admin", "Admin123!");
    const deptId = h.seeded!.rootDepartment.id;
    const observed: unknown[] = [];
    h.domainEventBus.subscribe("fault", () => {
      throw new Error("unavailable");
    });
    h.domainEventBus.subscribe("observer", async ({ type }, data) => {
      if (type === "user.created" || type === "department.updated") {
        const count = await h.db.$count(schema.sysUsers, eq(schema.sysUsers.username, "event-bot"));
        observed.push({ type, data, count });
      }
    });
    const created = await admin.json("/api/service-accounts", "POST", {
      username: "event-bot",
      name: "Event Bot",
      email: "event-bot@example.test",
      deptId,
      roleIds: [],
    });
    expect(created.status).toBe(201);
    const user = (await created.json()) as { id: string };
    const createDept = async (name: string) =>
      (
        (await (
          await admin.json("/api/departments", "POST", { name, parentId: deptId })
        ).json()) as { id: number }
      ).id;
    const parentId = await createDept("Top");
    const id = await createDept("Moved");
    expect(
      (await admin.json(`/api/departments/${id}/move`, "POST", { targetParentId: parentId }))
        .status,
    ).toBe(200);
    expect(observed).toEqual([
      {
        type: "user.created",
        data: { id: user.id, username: "event-bot", name: "Event Bot", deptId },
        count: 1,
      },
      { type: "department.updated", data: { id, parentId, name: "Moved" }, count: 1 },
    ]);
  });

  it("previews and serializes overlapping batches, applies dates, and audits skips and overrides", async () => {
    h = await createApiTestHarness({
      seed: true,
      webhooks: { urlValidation: { allowPrivateTargets: true } },
    });
    const admin = await h.signIn("admin", "Admin123!");
    const subscriptionId = await subscribe(admin);
    const disabled = await subscribe(admin, ["user.deleted"], false);
    const base = {
      subscriptionId,
      targetUrl: url,
      eventType: "user.deleted",
      payload: { data: { id: "u" } },
      eventId: "source",
      status: "dead_letter",
      createdAt: new Date("2026-11-01T00:00:00Z"),
    };
    await h.db.insert(deliveries).values([
      { ...base, id: "source" },
      { ...base, id: "disabled", subscriptionId: disabled },
      { ...base, id: "retry", status: "failed" },
      { ...base, id: "old", createdAt: new Date("2025-11-01T00:00:00Z") },
    ]);
    const filters = {
      eventType: base.eventType,
      createdFrom: base.createdAt.toISOString(),
      createdTo: base.createdAt.toISOString(),
    };
    expect(
      await (
        await admin.request("/api/webhooks/deliveries?" + new URLSearchParams(filters))
      ).json(),
    ).toMatchObject({ total: 3 });
    const run = async (body: unknown) => {
      const res = await admin.json(batch, "POST", body);
      expect(res.status).toBe(200);
      return (await res.json()) as {
        matched: number;
        enqueued: number;
        skippedAlreadyReplayed: number;
        skippedDisabled: number;
      };
    };
    expect(await run({ dryRun: true, filters })).toEqual({
      matched: 2,
      enqueued: 0,
      skippedAlreadyReplayed: 0,
      skippedDisabled: 1,
    });
    expect(await h.db.$count(deliveries)).toBe(4);
    const results = await Promise.all([run({ filters }), run({ filters })]);
    expect(results.map((r) => r.enqueued).sort((a, b) => a - b)).toEqual([0, 1]);
    expect(await run({ filters })).toEqual({
      matched: 2,
      enqueued: 0,
      skippedAlreadyReplayed: 1,
      skippedDisabled: 1,
    });
    const [child] = await h.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.replayedFromId, "source"));
    expect(child).toMatchObject({ payload: base.payload, eventId: "source", status: "pending" });
    for (const status of ["delivering", "succeeded", "failed", "dead_letter"]) {
      await h.db.update(deliveries).set({ status }).where(eq(deliveries.id, child!.id));
      const preview = await run({ deliveryIds: ["source"], dryRun: true });
      expect(preview.skippedAlreadyReplayed).toBe(
        ["delivering", "succeeded"].includes(status) ? 1 : 0,
      );
    }
    expect((await run({ filters: { ...filters, status: "failed" } })).enqueued).toBe(1);
    await h.db.delete(subscriptions).where(eq(subscriptions.id, disabled));
    expect(
      await run({ deliveryIds: ["disabled", "retry", "retry"], excludeAlreadyReplayed: false }),
    ).toEqual({ matched: 2, enqueued: 1, skippedAlreadyReplayed: 0, skippedDisabled: 1 });
    const logs = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.path, batch));
    expect(logs.some((log) => JSON.stringify(log.payload).includes("skippedAlreadyReplayed"))).toBe(
      true,
    );
    await h.db
      .insert(deliveries)
      .values(Array.from({ length: 501 }, (_, index) => ({ ...base, id: "batch-" + index })));
    expect((await run({ filters, dryRun: true })).matched).toBe(502);
    expect((await admin.json(batch, "POST", { filters })).status).toBe(400);
  });

  it("counts only terminal non-test deliveries and pushes a throttled private Notice to active operators", async () => {
    let status = 503;
    h = await createApiTestHarness({
      seed: true,
      webhooks: {
        urlValidation: { allowPrivateTargets: true },
        retryBaseDelayMs: 300,
        fetchImpl: async () => new Response("result", { status }),
      },
    });
    const admin = await h.signIn("admin", "Admin123!");
    const role = await admin.json("/api/roles", "POST", {
      code: "hook_operator",
      name: "Operator",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [PERMISSIONS.SYSTEM_WEBHOOK_UPDATE],
    });
    expect(role.status).toBe(201);
    const roleId = ((await role.json()) as { id: number }).id;
    async function provision(username: string, service = false, roleIds = [roleId]) {
      const res = await admin.json(service ? "/api/service-accounts" : "/api/users", "POST", {
        username,
        name: username,
        email: username + "@example.test",
        deptId: h.seeded!.rootDepartment.id,
        roleIds,
        ...(service ? {} : { password: "Password123!" }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    }
    const operator = await provision("alert_operator");
    const banned = await provision("alert_banned");
    await provision("alert_bot", true);
    await provision("alert_reader", false, []);
    expect((await admin.json(`/api/users/${banned}/status`, "POST", { banned: true })).status).toBe(
      200,
    );
    expect(
      (
        await admin.json("/api/settings/webhook", "PATCH", {
          "sys.webhook.alertMinDeliveries": 2,
          "sys.webhook.alertCooldownMinutes": 3,
        })
      ).status,
    ).toBe(200);
    const id = await subscribe(admin);
    const key = `{webhook}:alert-cooldown:${id}`;
    const worker = h.webhooksModule.startWorker({ concurrency: 1 });
    await worker.waitUntilReady();
    const stream = await admin.openSseStream();
    const list = async () =>
      ((await (await admin.request("/api/webhooks")).json()) as { items: unknown[] }).items[0];
    const count = (state: string) => h.db.$count(deliveries, eq(deliveries.status, state));
    const sendTest = async () => {
      const res = await admin.json(`/api/webhooks/${id}/test`, "POST");
      expect(res.status).toBe(202);
      const { id: testId } = (await res.json()) as { id: string };
      await waitForCondition(async () => {
        const [row] = await h.db.select().from(deliveries).where(eq(deliveries.id, testId));
        return row?.status === (status === 200 ? "succeeded" : "dead_letter");
      });
    };
    const publish = () => h.domainEventBus.publish("user.deleted", { id: "removed" });
    try {
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await sendTest();
      expect(await list()).toMatchObject({
        healthStatus: "healthy",
        deadLetterCount24h: 0,
        consecutiveFailures: 0,
      });
      await publish();
      await waitForCondition(async () => (await count("failed")) === 1);
      expect(await list()).toMatchObject({ consecutiveFailures: 0 });
      await waitForCondition(async () => (await count("dead_letter")) === 2);
      expect(await list()).toMatchObject({
        consecutiveFailures: 1,
        healthStatus: "degraded",
        deadLetterCount24h: 1,
      });
      status = 200;
      await sendTest();
      expect(await list()).toMatchObject({ consecutiveFailures: 1, healthStatus: "degraded" });
      expect(await h.redis.exists(key)).toBe(0);
      status = 503;
      await publish();
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED);
      const ttl = await h.redis.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(180);
      await publish();
      await waitForCondition(async () => (await count("dead_letter")) === 4);
      expect(await list()).toMatchObject({
        consecutiveFailures: 3,
        enabled: true,
        healthStatus: "unhealthy",
        deadLetterCount24h: 3,
      });
      status = 200;
      await publish();
      await waitForCondition(async () => (await count("succeeded")) === 2);
      expect(await list()).toMatchObject({ consecutiveFailures: 0 });
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await h.db
        .update(deliveries)
        .set({ updatedAt: twoHoursAgo })
        .where(eq(deliveries.status, "dead_letter"));
      expect(await list()).toMatchObject({ healthStatus: "healthy", deadLetterCount24h: 3 });
      await h.db
        .update(deliveries)
        .set({ updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(deliveries.status, "dead_letter"));
      expect(await list()).toMatchObject({ healthStatus: "healthy", deadLetterCount24h: 0 });
      const alerts = await h.db
        .select()
        .from(schema.sysNotices)
        .where(eq(schema.sysNotices.actionUrl, "/system/webhooks"));
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ createdBy: null, publishedBy: null });
      expect(new Set(alerts[0]!.recipientUserIds)).toEqual(
        new Set([h.seeded!.superAdminUserId, operator]),
      );
    } finally {
      await stream.close();
      await worker.close();
    }
  }, 30000);

  it("reconciles stale delivering webhooks into dead_letter or requeued failed attempts", async () => {
    h = await createApiTestHarness({
      seed: true,
      webhooks: {
        urlValidation: { allowPrivateTargets: true },
        fetchImpl: async () => new Response("ok", { status: 200 }),
      },
    });
    const admin = await h.signIn("admin", "Admin123!");
    const subId = await subscribe(admin, ["user.deleted"]);
    const staleAt = new Date(Date.now() - 120_000);
    const exhaustedId = crypto.randomUUID();
    const retryableId = crypto.randomUUID();

    await h.db.insert(deliveries).values([
      {
        id: exhaustedId,
        subscriptionId: subId,
        targetUrl: url,
        eventType: "user.deleted",
        eventId: "evt-exhausted",
        payload: { id: "evt-exhausted" },
        status: "delivering",
        attemptCount: 2,
        maxAttempts: 2,
        createdAt: staleAt,
        updatedAt: staleAt,
      },
      {
        id: retryableId,
        subscriptionId: subId,
        targetUrl: url,
        eventType: "user.deleted",
        eventId: "evt-retryable",
        payload: { id: "evt-retryable" },
        status: "delivering",
        attemptCount: 1,
        maxAttempts: 3,
        createdAt: staleAt,
        updatedAt: staleAt,
      },
    ]);

    const worker = h.webhooksModule.startWorker({ concurrency: 1 });
    await worker.waitUntilReady();
    try {
      await waitForCondition(async () => {
        const [exhausted] = await h.db
          .select()
          .from(deliveries)
          .where(eq(deliveries.id, exhaustedId));
        const [retryable] = await h.db
          .select()
          .from(deliveries)
          .where(eq(deliveries.id, retryableId));
        return exhausted?.status === "dead_letter" && retryable?.status === "succeeded";
      });
    } finally {
      await worker.close();
    }
  }, 30000);
});
