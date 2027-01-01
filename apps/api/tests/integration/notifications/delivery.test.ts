import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { promisify } from "node:util";

import { createFieldCryptoKeyRing, decryptField, encryptField, schema } from "@tenson/db";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { logger } from "../../../src/lib/infra/observability";
import { defineDomainEvent } from "../../../src/modules/domain-events";
import { defineNotification, defineNotificationTopic } from "../../../src/modules/notifications";
import { payloadContext } from "../../../src/modules/notifications/worker";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

const deliveries = schema.sysNotificationDeliveries;
const changed = defineDomainEvent({
  type: "sample.changed",
  group: "sample",
  labelKey: "sample.title",
  descriptionKey: "sample.description",
  webhookSubscribable: false,
  payloadSchema: z.strictObject({ users: z.array(z.string()), message: z.string() }),
});
const topic = defineNotificationTopic({
  key: "sample.changes",
  group: "sample",
  labelKey: "sample.title",
  descriptionKey: "sample.description",
  defaultChannels: ["sample"],
});
const definition = defineNotification({
  event: changed,
  topicKey: topic.key,
  severity: "info",
  recipients: ({ users }) => users,
  cancellationKey: () => "sample:one",
  render: ({ message }) => ({ title: "Example", body: message }),
});

describe("Notification Delivery", () => {
  let h: ApiTestHarness;
  afterEach(async () => h?.dispose());

  it("rotates pending and dead-letter payloads via db:reencrypt before retiring the old key", async () => {
    const oldKey = randomBytes(32).toString("hex");
    const newKey = randomBytes(32).toString("hex");
    const oldRing = createFieldCryptoKeyRing({ primaryVersion: "v1", primaryKeyHex: oldKey });
    const sent: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      fieldCryptoKeyRing: createFieldCryptoKeyRing({ primaryVersion: "v2", primaryKeyHex: newKey }),
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message.subject);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    const row = (status: "pending" | "dead_letter" | "delivered") => {
      const id = randomUUID();
      const message = { address: "ops@example.test", title: status, body: "Private report" };
      return {
        id,
        status,
        channel: "email",
        topicKey: "ops.webhook_health",
        eventType: "webhook.health_degraded",
        payloadEncrypted:
          status === "delivered"
            ? null
            : encryptField(JSON.stringify(message), oldRing, payloadContext(id)),
      };
    };
    const dead = row("dead_letter");
    await h.db.insert(deliveries).values([row("pending"), dead, row("delivered")]);
    const read = () => h.db.select().from(deliveries).orderBy(deliveries.id);
    const before = await read();
    const env = {
      NODE_ENV: "test",
      DATABASE_URL: h.databaseUrl,
      FIELD_ENCRYPTION_KEY: newKey,
      FIELD_ENCRYPTION_KEY_VERSION: "v2",
      FIELD_ENCRYPTION_LEGACY_KEYS: "v1:" + oldKey,
      BLIND_INDEX_KEY: randomBytes(32).toString("hex"),
    };
    async function rotate(...args: string[]) {
      // 维护命令只接收本用例的连接与临时密钥，跳过开发工作区的 .env。
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--import",
          "data:text/javascript,process.loadEnvFile=()=>{}",
          "--import",
          "tsx",
          "src/scripts/reencrypt-fields.ts",
          "--batch-size",
          "1",
          ...args,
        ],
        { env },
      );
      return stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { target?: string })
        .findLast(({ target }) => target === "sys_notification_deliveries");
    }
    const preview = await rotate("--dry-run");
    expect(await read()).toEqual(before);
    expect(preview).toMatchObject({ scanned: 2, changed: 2, dryRun: true, complete: true });
    expect(await rotate()).toMatchObject({ scanned: 2, changed: 2, dryRun: false, complete: true });
    const rotated = expect.stringMatching(/^v2:aad1:/);
    expect(await read()).toEqual(
      before.map((entry) => ({
        ...entry,
        payloadEncrypted: entry.payloadEncrypted ? rotated : null,
      })),
    );
    const admin = await h.signIn("admin", "Admin123!");
    expect(
      (await admin.json("/api/monitor/notifications/deliveries/" + dead.id + "/replay", "POST"))
        .status,
    ).toBe(200);
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(
      async () => (await h.db.$count(deliveries, eq(deliveries.status, "delivered"))) === 3,
    );
    expect(sent.sort()).toEqual(["dead_letter", "pending"]);
    expect((await read()).map((entry) => entry.payloadEncrypted)).toEqual([null, null, null, null]);
  });

  it("does not mark a live signal delivered when Redis rejects publication", async () => {
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["in_app"] }],
        definitions: [
          defineNotification({
            ...definition,
            inAppMode: "live_signal",
            liveSignalEvent: { type: "agent.approval.changed", payload: {} },
          }),
        ],
      },
    });
    const user = crypto.randomUUID();
    await h.redis.acl("SETUSER", user, "on", "nopass", "~*", "&*", "+@all", "-publish");
    try {
      await h.redis.auth(user, "");
      await h.domainEventBus.publish(changed.type, {
        users: [h.seeded!.superAdminUserId],
        message: "Refresh",
      });
      expect(await h.db.select().from(deliveries)).toMatchObject([
        {
          channel: "in_app",
          status: "dead_letter",
          deliveredAt: null,
          errorSummary: "transport_rejected",
        },
      ]);
    } finally {
      await h.redis.auth("default", "");
      await h.redis.acl("DELUSER", user);
    }
  });

  it("keeps a failed insert private and applies the cooldown only to committed Notifications", async () => {
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["in_app"] }],
        definitions: [{ ...definition, dedupeKey: () => "operation", cooldownSeconds: 60 }],
      },
    });
    await h.pool.query("ALTER TABLE sys_notifications ADD CONSTRAINT reject_insert CHECK (false)");
    using log = vi.spyOn(logger, "error").mockImplementation(() => {});
    const userId = h.seeded!.superAdminUserId;
    await h.domainEventBus.publish(changed.type, { users: [userId], message: "Private report" });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ type: changed.type, subscriber: "notifications" }),
      expect.any(String),
    );
    const output = JSON.stringify(log.mock.calls);
    expect(output).not.toContain(userId);
    expect(output).not.toMatch(/Private report|Example/);

    await h.pool.query("ALTER TABLE sys_notifications DROP CONSTRAINT reject_insert");
    const publish = () =>
      h.domainEventBus.publish(changed.type, { users: [userId], message: "Recovered" });
    await Promise.all([publish(), publish()]);
    const admin = await h.signIn("admin", "Admin123!");
    expect(await (await admin.request("/api/notifications")).json()).toMatchObject({
      total: 1,
      items: [{ title: "Example" }],
    });
  });

  it("keeps only bound ciphertext until cancellation or delivery, recovering a lost queue job", async () => {
    const received: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["sample", "offline", "missing"] }],
        definitions: [definition],
        channels: [
          ...["offline", "missing"].map((key) => ({
            key,
            labelKey: key,
            available: () => false,
            destination: () => (key === "missing" ? null : { address: "test", masked: "t***" }),
            async send() {
              received.push(key);
              return { delivered: true };
            },
          })),
          {
            key: "sample",
            labelKey: "sample.channel",
            available: () => true,
            destination: ({ email }) => ({ address: email, masked: "a***@example.test" }),
            async send(message, signal) {
              signal.throwIfAborted();
              received.push(message.body);
              return { delivered: true };
            },
          },
        ],
      },
    });
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Private report",
    });
    const queue = h.notifications.queue.getQueue();
    const jobs = await queue.getWaiting();
    expect(jobs.map((job) => job.data)).toEqual([{ deliveryId: expect.any(String) }]);
    const [pending] = await h.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.id, jobs[0]!.data.deliveryId));
    expect(pending).toMatchObject({ status: "pending", payloadEncrypted: expect.any(String) });
    expect(JSON.stringify(pending)).not.toMatch(/Private report|admin@example.com/);
    const context = {
      table: "sys_notification_deliveries",
      column: "payload_encrypted",
      recordId: pending!.id,
    };
    expect(decryptField(pending!.payloadEncrypted!, h.fieldCryptoKeyRing, context)).toContain(
      "Private report",
    );
    expect(() =>
      decryptField(pending!.payloadEncrypted!, h.fieldCryptoKeyRing, {
        ...context,
        recordId: "other",
      }),
    ).toThrow();

    expect(await h.notifications.cancelPending("sample:one")).toBe(1);
    expect(await queue.getWaiting()).toHaveLength(0);
    expect(await h.notifications.cancelPending("sample:one")).toBe(0);

    expect(await h.db.select().from(deliveries)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: pending!.id, status: "cancelled", payloadEncrypted: null }),
        expect.objectContaining({
          channel: "missing",
          status: "skipped_no_destination",
          payloadEncrypted: null,
        }),
        expect.objectContaining({
          channel: "offline",
          status: "skipped_degraded",
          payloadEncrypted: null,
        }),
      ]),
    );

    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Next report",
    });
    const [lost] = await queue.getWaiting();
    await lost!.remove();
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(() => received.length > 0);
    await expect
      .poll(
        async () =>
          (await h.db.select().from(deliveries).where(eq(deliveries.id, lost!.data.deliveryId)))[0],
      )
      .toMatchObject({ status: "delivered", payloadEncrypted: null, attempts: 1 });
    expect(received).toEqual(["Next report"]);
  });

  it("cancels queued email when a recipient is disabled or the original address no longer belongs to them", async () => {
    const sent: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["email"] }],
        definitions: [definition],
      },
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(...message.to);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    const users = schema.sysUsers;
    const create = (username: string) =>
      h.createUser({
        username,
        name: username,
        password: "Password123!",
        email: username + "@example.test",
        deptId: h.seeded!.rootDepartment.id,
      });
    const disabled = await create("disabled");
    const moved = await create("moved");
    await h.domainEventBus.publish(changed.type, {
      users: [disabled.id, moved.id],
      message: "Private report",
    });
    await h.db.update(users).set({ banned: true }).where(eq(users.id, disabled.id));
    await h.db
      .update(users)
      .set({ email: "replacement@example.test" })
      .where(eq(users.id, moved.id));
    await h.notifications.startWorker().waitUntilReady();
    await expect
      .poll(async () =>
        h.db
          .select({ status: deliveries.status, payload: deliveries.payloadEncrypted })
          .from(deliveries),
      )
      .toEqual([
        { status: "cancelled", payload: null },
        { status: "cancelled", payload: null },
      ]);
    expect(sent).toEqual([]);
  });

  it("records a preparation failure without consuming transport attempts for unreadable ciphertext", async () => {
    const sent: string[] = [];
    h = await createApiTestHarness({
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message.text);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    await h.db.insert(deliveries).values({
      id: crypto.randomUUID(),
      topicKey: "ops.webhook_health",
      eventType: "webhook.health_degraded",
      channel: "email",
      status: "pending",
      payloadEncrypted: "invalid-ciphertext",
    });
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(
      async () => (await h.db.$count(deliveries, eq(deliveries.status, "dead_letter"))) === 1,
      6000,
    );
    expect(await h.db.select().from(deliveries)).toMatchObject([
      {
        attempts: 0,
        errorSummary: "preparation_failed",
      },
    ]);
    expect(sent).toEqual([]);
  });

  it("closes a lost claim without discarding the receipt of an equally old active job", async () => {
    const gate = Promise.withResolvers<void>();
    const sent: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["email"] }],
        definitions: [definition],
      },
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message.text);
          await gate.promise;
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    const publish = (message: string) =>
      h.domainEventBus.publish(changed.type, { users: [h.seeded!.superAdminUserId], message });
    await publish("Lost");
    const queue = h.notifications.queue.getQueue();
    const [lost] = await queue.getWaiting();
    await lost!.remove();
    await h.db.update(deliveries).set({ status: "delivering", attempts: 1 });
    await publish("Active");
    const [active] = await queue.getWaiting();
    const read = async (id: string) =>
      (await h.db.select().from(deliveries).where(eq(deliveries.id, id)))[0]!;
    try {
      await h.notifications.startWorker().waitUntilReady();
      await waitForCondition(() => sent.length === 1);
      await h.db.update(deliveries).set({ updatedAt: new Date(Date.now() - 60_000) });
      await h.notifications.startWorker().waitUntilReady();
      await waitForCondition(
        async () => (await read(lost!.data.deliveryId)).status === "dead_letter",
      );
      expect((await read(active!.data.deliveryId)).status).toBe("delivering");
    } finally {
      gate.resolve();
    }
    await expect
      .poll(() => read(active!.data.deliveryId))
      .toMatchObject({ status: "delivered", attempts: 1 });
    expect(sent).toEqual([expect.stringContaining("Active")]);
  });

  it("retains uncertain deliveries as dead letters without repeating a possible send", async () => {
    const sent: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [topic],
        definitions: [definition],
        channels: [
          {
            key: "sample",
            labelKey: "sample.channel",
            available: () => true,
            destination: ({ email }) => ({ address: email, masked: "a***@example.test" }),
            async send(message) {
              sent.push(message.body);
              return { delivered: true, provider: "example", messageId: "accepted" };
            },
          },
        ],
      },
    });
    const publish = (message: string) =>
      h.domainEventBus.publish(changed.type, { users: [h.seeded!.superAdminUserId], message });
    await publish("Interrupted");
    const queue = h.notifications.queue.getQueue();
    const [lost] = await queue.getWaiting();
    await lost!.remove();
    await h.db
      .update(deliveries)
      .set({ status: "delivering", attempts: 1, updatedAt: new Date(Date.now() - 60_000) })
      .where(eq(deliveries.id, lost!.data.deliveryId));
    // The provider accepts the second message, but the receipt cannot be committed.
    await h.pool.query(
      "ALTER TABLE sys_notification_deliveries ADD CONSTRAINT reject_receipt CHECK (status <> 'delivered')",
    );
    await publish("Accepted");
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(
      async () => (await h.db.$count(deliveries, eq(deliveries.status, "dead_letter"))) === 2,
      5000,
    );
    expect(sent).toEqual(["Accepted"]);
    for (const row of await h.db.select().from(deliveries)) {
      expect(row).toMatchObject({
        attempts: 1,
        deliveredAt: null,
        payloadEncrypted: expect.any(String),
        errorSummary: expect.stringContaining("unknown"),
      });
    }
  });

  it("recovers a missing retry within the original budget and keeps dead-letter ciphertext", async () => {
    const attempts: string[] = [];
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [{ ...topic, defaultChannels: ["email"] }],
        definitions: [definition],
      },
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(mail) {
          attempts.push(mail.text);
          return { delivered: false, provider: "smtp", degraded: false, reason: "Unavailable" };
        },
      },
    });
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Last attempt",
    });
    const [retry] = await h.notifications.queue.getQueue().getWaiting();
    await retry!.remove();
    await h.db
      .update(deliveries)
      .set({ status: "failed", attempts: 2, nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(deliveries.id, retry!.data.deliveryId));
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(() => attempts.length > 0);
    await expect
      .poll(async () => (await h.db.select().from(deliveries))[0])
      .toMatchObject({ status: "dead_letter", attempts: 3, payloadEncrypted: expect.any(String) });
    expect(attempts).toEqual([expect.stringContaining("Last attempt")]);
  });

  it("retries outbound transport failures without recording the provider's message in Redis", async () => {
    const received: string[] = [];
    let unavailable = true;
    h = await createApiTestHarness({
      seed: true,
      domainEvents: [changed],
      notifications: {
        topics: [topic],
        definitions: [definition],
        channels: [
          {
            key: "sample",
            labelKey: "sample.channel",
            available: () => true,
            destination: ({ email }) => ({ address: email, masked: "a***@example.test" }),
            async send(message) {
              if (unavailable) {
                unavailable = false;
                throw new Error(`Rejected ${message.address}: ${message.body}`);
              }
              received.push(message.body);
              return { delivered: true };
            },
          },
        ],
      },
    });
    await h.domainEventBus.publish(changed.type, {
      users: [h.seeded!.superAdminUserId],
      message: "Private report",
    });
    const queue = h.notifications.queue.getQueue();
    const [job] = await queue.getWaiting();
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(() => received.length === 1, 5000);
    expect(received).toEqual(["Private report"]);
    const retried = await queue.getJob(job!.id!);
    expect(JSON.stringify(retried)).not.toMatch(/Private report|admin@example.com/);
  });
});
