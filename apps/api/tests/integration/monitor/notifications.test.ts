import { decryptField, encryptField, schema } from "@tenson/db";
import { DATA_SCOPES, type DataScope, type PermissionCode } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const base = "/api/monitor/notifications/deliveries";
const deliveries = schema.sysNotificationDeliveries;

describe("Notification Delivery monitor", () => {
  let h: ApiTestHarness;
  let admin: TestSession;

  async function operator(
    username: string,
    dataScope: DataScope,
    permissionCodes: PermissionCode[],
  ) {
    const role = await admin.json("/api/roles", "POST", {
      name: username,
      code: username,
      dataScope,
      status: "active",
      permissionCodes,
      customDeptIds: [],
    });
    expect(role.status).toBe(201);
    const result = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: username + "@example.test",
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
      roleIds: [((await role.json()) as { id: number }).id],
    });
    expect(result.status).toBe(201);
    return h.signIn(username, "Password123!");
  }
  function deadLetter(id: string): typeof deliveries.$inferInsert {
    const payload = {
      address: "secret@example.test",
      title: "Confidential",
      body: "Private report",
      html: "<p>Private report</p>",
      severity: "warning",
      topicKey: "ops.webhook_health",
    };
    return {
      id,
      topicKey: payload.topicKey,
      eventType: "webhook.health_degraded",
      channel: "email",
      status: "dead_letter",
      attempts: 3,
      destinationMasked: "s***@example.test",
      errorSummary: "transport_rejected",
      providerMessageId: "secret@example.test",
      cancellationKey: "Confidential",
      dedupeKey: "Confidential",
      createdAt: new Date("2026-01-15T00:00:00Z"),
      payloadEncrypted: encryptField(JSON.stringify(payload), h.fieldCryptoKeyRing, {
        table: "sys_notification_deliveries",
        column: "payload_encrypted",
        recordId: id,
      }),
    };
  }

  const sent: string[] = [];
  beforeEach(async () => {
    sent.length = 0;
    h = await createApiTestHarness({
      seed: true,
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message.text);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    admin = await h.signIn("admin", "Admin123!");
  }, 120_000);
  afterEach(async () => h?.dispose());

  it("applies all five Data Scopes to the recipient User, including external destinations only for ALL", async () => {
    const root = h.seeded!.rootDepartment.id;
    const department = async (parentId: number, name: string) => {
      const result = await admin.json("/api/departments", "POST", {
        parentId,
        name,
        sortOrder: 1,
        status: "active",
      });
      expect(result.status).toBe(201);
      return ((await result.json()) as { id: number }).id;
    };
    const team = await department(root, "Team");
    const sub = await department(team, "Subteam");
    const sibling = await department(root, "Sibling");
    const user = async (username: string, deptId: number, roleIds: number[] = []) => {
      const result = await admin.json("/api/users", "POST", {
        username,
        name: username,
        email: username + "@example.test",
        password: "Password123!",
        deptId,
        roleIds,
      });
      expect(result.status).toBe(201);
      return ((await result.json()) as { id: string }).id;
    };
    const teamId = await user("member_team", team);
    const subId = await user("member_sub", sub);
    const siblingId = await user("member_sibling", sibling);
    const unprivileged = await h.signIn("member_team", "Password123!");
    expect((await unprivileged.request(base)).status).toBe(403);
    await h.db.insert(deliveries).values(
      [teamId, subId, siblingId, null].map((recipientUserId, index) => ({
        id: ["team", "sub", "sibling", "external"][index]!,
        recipientUserId,
        topicKey: "ops.webhook_health",
        eventType: "webhook.health_degraded",
        channel: "email",
        status: "delivered" as const,
      })),
    );
    const expected = [
      [DATA_SCOPES.DEPT, ["team"]],
      [DATA_SCOPES.DEPT_AND_CHILD, ["sub", "team"]],
      [DATA_SCOPES.CUSTOM, ["sibling"]],
      [DATA_SCOPES.SELF, ["sub"]],
      [DATA_SCOPES.ALL, ["external", "sibling", "sub", "team"]],
    ] as const;
    for (const [dataScope, ids] of expected) {
      const username = "op_" + dataScope.toLowerCase();
      const role = await admin.json("/api/roles", "POST", {
        name: username,
        code: username,
        dataScope,
        status: "active",
        permissionCodes: ["monitor:notification:list"],
        customDeptIds: dataScope === DATA_SCOPES.CUSTOM ? [sibling] : [],
      });
      expect(role.status).toBe(201);
      const actor = await user(username, team, [((await role.json()) as { id: number }).id]);
      if (dataScope === DATA_SCOPES.SELF) {
        await h.db
          .update(schema.sysUsers)
          .set({ createdBy: actor })
          .where(eq(schema.sysUsers.id, subId));
      }
      const operator = await h.signIn(username, "Password123!");
      const response = await operator.request(base);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { items: { id: string }[]; total: number };
      expect(body.items.map(({ id }) => id).sort(), dataScope).toEqual(ids);
      expect(body.total).toBe(ids.length);
    }
  });

  it("pages and filters dead letters using only redacted metadata and includes the registered filter choices", async () => {
    const sample = deadLetter("private-target");
    await h.db
      .insert(deliveries)
      .values([
        sample,
        { ...sample, id: "other-date", createdAt: new Date("2026-02-01T00:00:00Z") },
        { ...sample, id: "other-event", eventType: "job.failed" },
        { ...sample, id: "other-channel", channel: "sample" },
        { ...sample, id: "other-topic", topicKey: "ops.job_failure" },
        { ...sample, id: "other-status", status: "failed" },
        { ...sample, id: "other-target", destinationMasked: "a***@example.org" },
        { ...sample, id: "erased", payloadEncrypted: null },
      ]);
    const params = new URLSearchParams({
      status: "dead_letter",
      channel: "email",
      topicKey: "ops.webhook_health",
      eventType: "webhook.health_degraded",
      keyword: "s***@example.test",
      createdFrom: "2026-01-01T00:00:00Z",
      createdTo: "2026-01-31T23:59:59Z",
      pageSize: "1",
    });
    const response = await admin.request(base + "?" + params, {
      headers: { "accept-language": "en-US" },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      total: 2,
      page: 1,
      pageSize: 1,
      items: [
        {
          id: "private-target",
          status: "dead_letter",
          destinationMasked: "s***@example.test",
          errorSummary: "Notification transport did not accept the message",
          replayable: true,
        },
      ],
      channels: expect.arrayContaining([{ key: "email", label: "Email" }]),
      topics: expect.arrayContaining([
        expect.objectContaining({ key: "ops.webhook_health", group: "ops" }),
      ]),
      eventTypes: expect.arrayContaining(["webhook.health_degraded"]),
    });
    expect(JSON.stringify(body)).not.toMatch(
      /secret@example.test|Confidential|payloadEncrypted|cancellationKey|dedupeKey|recipientUserId|providerMessageId/,
    );
    params.set("page", "2");
    expect(await (await admin.request(base + "?" + params)).json()).toMatchObject({
      items: [{ id: "erased", replayable: false }],
    });
    params.set("keyword", "secret@example.test");
    expect(await (await admin.request(base + "?" + params)).json()).toMatchObject({ total: 0 });
  });

  it("searches the displayed delivery diagnosis in the request language for both listing and replay", async () => {
    await h.db
      .insert(deliveries)
      .values([
        deadLetter("rejected"),
        { ...deadLetter("interrupted"), errorSummary: "outcome_unknown" },
        { ...deadLetter("unreadable"), errorSummary: "preparation_failed" },
      ]);
    for (const [locale, id, keyword] of [
      ["zh-CN", "rejected", "通知渠道未接收消息"],
      ["ja-JP", "interrupted", "送信が中断され、配信結果は不明です。"],
      ["en-US", "unreadable", "Failed to prepare the notification for delivery."],
    ] as const) {
      const headers = { "accept-language": locale };
      const list = await admin.request(base + "?" + new URLSearchParams({ keyword }), { headers });
      expect(await list.json()).toMatchObject({ total: 1, items: [{ id, errorSummary: keyword }] });
      const preview = await admin.json(
        base + "/batch-replay",
        "POST",
        { filters: { keyword }, dryRun: true },
        headers,
      );
      expect(await preview.json()).toMatchObject({ matched: 1 });
    }
  });

  it("explains a reversed date range at the end field for listing and replay", async () => {
    const filters = { createdFrom: "2026-02-02T00:00:00Z", createdTo: "2026-02-01T00:00:00Z" };
    const headers = { "accept-language": "en-US" };
    const list = await admin.request(base + "?" + new URLSearchParams(filters), { headers });
    const replay = await admin.json(
      base + "/batch-replay",
      "POST",
      { filters, dryRun: true },
      headers,
    );
    const message = "The end date must not precede the start date.";
    for (const [response, path] of [
      [list, ["createdTo"]],
      [replay, ["filters", "createdTo"]],
    ] as const) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message, details: [{ path, message }] });
    }
  });

  it("includes the last microseconds of a day and excludes the next midnight in listings and replays", async () => {
    await h.db
      .insert(deliveries)
      .values([
        deadLetter("end-of-day"),
        { ...deadLetter("midnight"), createdAt: new Date("2026-02-01T00:00:00Z") },
      ]);
    await h.pool.query(
      "update sys_notification_deliveries set created_at = '2026-01-31 23:59:59.999500+00' where id = 'end-of-day'",
    );
    const filters = { createdFrom: "2026-01-31T00:00:00Z", createdTo: "2026-02-01T00:00:00Z" };
    expect(
      await (await admin.request(base + "?" + new URLSearchParams(filters))).json(),
    ).toMatchObject({
      total: 1,
      items: [{ id: "end-of-day" }],
    });
    const replay = (dryRun: boolean) =>
      admin.json(base + "/batch-replay", "POST", { filters, dryRun });
    expect(await (await replay(true)).json()).toMatchObject({ matched: 1 });
    expect(await (await replay(false)).json()).toMatchObject({ matched: 1, enqueued: 1 });
    const [child] = await h.db.select().from(deliveries).where(eq(deliveries.status, "pending"));
    expect(child?.replayedFromId).toBe("end-of-day");
  });

  it("authorizes a single replay, binds its ciphertext to one child under contention and audits the committed pair", async () => {
    const original = deadLetter("single-replay");
    await h.db
      .insert(deliveries)
      .values([
        original,
        { ...deadLetter("done"), status: "delivered", payloadEncrypted: null },
        { ...deadLetter("expired"), payloadEncrypted: null },
      ]);
    const replay = (session: TestSession, id = original.id) =>
      session.json(base + "/" + id + "/replay", "POST");
    const viewer = await operator("viewer", DATA_SCOPES.ALL, ["monitor:notification:list"]);
    const restricted = await operator("restricted", DATA_SCOPES.DEPT, [
      "monitor:notification:replay",
    ]);
    expect((await replay(viewer)).status).toBe(403);
    expect((await replay(restricted)).status).toBe(404);
    expect((await replay(admin, "done")).status).toBe(409);
    expect((await replay(admin, "expired")).status).toBe(409);
    const responses = await Promise.all([replay(admin), replay(admin)]);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
    const { id } = (await responses.find((r) => r.ok)!.json()) as { id: string };
    const children = await h.db
      .select()
      .from(deliveries)
      .where(eq(deliveries.replayedFromId, original.id));
    expect(children).toHaveLength(1);
    expect(children[0]).toMatchObject({
      id,
      status: "pending",
      attempts: 0,
      replayedFromId: original.id,
    });
    const context = {
      table: "sys_notification_deliveries",
      column: "payload_encrypted",
      recordId: id,
    };
    expect(decryptField(children[0]!.payloadEncrypted!, h.fieldCryptoKeyRing, context)).toContain(
      "Private report",
    );
    expect(() =>
      decryptField(children[0]!.payloadEncrypted!, h.fieldCryptoKeyRing, {
        ...context,
        recordId: original.id,
      }),
    ).toThrow();
    const queue = h.notifications.queue.getQueue();
    expect((await queue.getJob(id))?.data).toEqual({ deliveryId: id });
    const list = await (await admin.request(base + "?keyword=single-replay")).json();
    expect(list).toMatchObject({
      items: [{ id: original.id, status: "dead_letter", replayable: false }],
    });
    const logs = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:notification:replay"));
    const audit = logs.find((row) => row.statusCode === 200);
    expect(JSON.stringify(audit)).toContain(id);
    expect(JSON.stringify(audit)).toContain(original.id);
    expect(JSON.stringify(logs)).not.toMatch(/secret@example.test|Private report|Confidential/);
  });

  it("erases both ciphertexts after the Worker sends the replay, keeping the original dead letter immutable", async () => {
    const original = deadLetter("after-success");
    await h.db.insert(deliveries).values(original);
    const response = await admin.json(base + "/" + original.id + "/replay", "POST");
    const { id } = (await response.json()) as { id: string };
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(
      async () =>
        (await h.db.select().from(deliveries).where(eq(deliveries.id, id)))[0]?.status ===
        "delivered",
    );
    expect(sent).toEqual(["Private report"]);
    const rows = await h.db
      .select({
        id: deliveries.id,
        status: deliveries.status,
        payload: deliveries.payloadEncrypted,
      })
      .from(deliveries);
    expect(rows).toEqual(
      expect.arrayContaining([
        { id: original.id, status: "dead_letter", payload: null },
        { id, status: "delivered", payload: null },
      ]),
    );
  });

  it("offers only the last dead letter for replay and erases the full chain on success", async () => {
    const first = deadLetter("first");
    const last = { ...deadLetter("last"), replayedFromId: first.id };
    await h.db.insert(deliveries).values([first, last]);
    const filters = { channel: "email" };
    const batch = (dryRun: boolean) =>
      admin.json(base + "/batch-replay", "POST", { filters, dryRun });
    expect(await (await batch(true)).json()).toMatchObject({ matched: 1 });
    expect(await (await admin.request(base)).json()).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: "first", replayable: false }),
        expect.objectContaining({ id: "last", replayable: true }),
      ]),
    });
    expect((await admin.json(base + "/first/replay", "POST")).status).toBe(409);
    const results = await Promise.all([batch(false), batch(false)]);
    expect(await Promise.all(results.map((response) => response.json()))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ enqueued: 1 }),
        expect.objectContaining({ enqueued: 0 }),
      ]),
    );
    await h.notifications.startWorker().waitUntilReady();
    await waitForCondition(
      async () => (await h.db.$count(deliveries, eq(deliveries.status, "delivered"))) === 1,
    );
    expect(sent).toEqual(["Private report"]);
    expect(
      await h.db
        .select({ parent: deliveries.replayedFromId, payload: deliveries.payloadEncrypted })
        .from(deliveries),
    ).toEqual(
      expect.arrayContaining([
        { parent: null, payload: null },
        { parent: first.id, payload: null },
        { parent: last.id, payload: null },
      ]),
    );
  });

  it("previews only scoped replayable matches, accepts explicit or filtered batches and excludes active replays", async () => {
    const ops = await operator("batch_operator", DATA_SCOPES.DEPT, ["monitor:notification:replay"]);
    const within = (id: string) => ({
      ...deadLetter(id),
      recipientUserId: h.seeded!.superAdminUserId,
    });
    await h.db
      .insert(deliveries)
      .values([
        within("batch-1"),
        within("batch-2"),
        within("batch-3"),
        deadLetter("external"),
        { ...within("batch-expired"), payloadEncrypted: null },
        { ...within("batch-deferred"), status: "deferred" },
      ]);
    const batch = (body: unknown) => ops.json(base + "/batch-replay", "POST", body);
    const filters = { channel: "email", topicKey: "ops.webhook_health", keyword: "batch-" };
    const preview = await batch({ filters: {}, dryRun: true });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toEqual({ matched: 3, enqueued: 0, limit: 500 });
    expect((await batch({ deliveryIds: ["batch-1", "external"] })).status).toBe(404);
    expect((await batch({ deliveryIds: ["batch-1", "batch-deferred"] })).status).toBe(409);
    expect((await batch({ deliveryIds: ["batch-1", "batch-expired"] })).status).toBe(409);
    expect(await h.db.$count(deliveries)).toBe(6);
    const selected = await batch({ deliveryIds: ["batch-1", "batch-2"] });
    expect(await selected.json()).toEqual({ matched: 2, enqueued: 2, limit: 500 });
    const filtered = await batch({ filters });
    expect(await filtered.json()).toEqual({ matched: 1, enqueued: 1, limit: 500 });
    expect(await (await batch({ filters, dryRun: true })).json()).toEqual({
      matched: 0,
      enqueued: 0,
      limit: 500,
    });
    const children = await h.db.select().from(deliveries).where(eq(deliveries.status, "pending"));
    expect(new Set(children.map((row) => row.replayedFromId))).toEqual(
      new Set(["batch-1", "batch-2", "batch-3"]),
    );
    const logs = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:notification:batch-replay"));
    for (const child of children) expect(JSON.stringify(logs)).toContain(child.id);
    expect(JSON.stringify(logs)).not.toMatch(/secret@example.test|Private report|Confidential/);
  });

  it("counts the full preview but rejects more than 500 matching deliveries before dispatch", async () => {
    await h.db
      .insert(deliveries)
      .values(Array.from({ length: 501 }, (_, i) => deadLetter("limit-" + i)));
    const filters = { keyword: "limit-" };
    const preview = await admin.json(base + "/batch-replay", "POST", { filters, dryRun: true });
    expect(await preview.json()).toEqual({ matched: 501, enqueued: 0, limit: 500 });
    const result = await admin.json(base + "/batch-replay", "POST", { filters });
    expect(result.status).toBe(400);
    expect(await h.db.$count(deliveries)).toBe(501);
  });

  it("rejects a payload authenticated for a different delivery without scheduling any replay", async () => {
    const invalid = { ...deadLetter("other-id"), id: "wrong-aad" };
    await h.db.insert(deliveries).values(invalid);
    const response = await admin.json(base + "/wrong-aad/replay", "POST");
    expect(response.status).toBe(409);
    expect(await h.db.$count(deliveries)).toBe(1);
  });

  it("links database-managed jobs to the Notification Delivery monitor", async () => {
    const queues = await (await admin.request("/api/monitor/queues")).json();
    expect(queues).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({
          name: "notification-deliveries",
          managementMode: "db_managed",
          allowRetryFailed: false,
          allowPause: true,
          relatedRoute: "/monitor/notifications",
        }),
      ]),
    });
  });
});
