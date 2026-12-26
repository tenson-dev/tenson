import { randomUUID } from "node:crypto";

import { schema } from "@tenson/db";
import { FILE_BIZ_TYPE_VALUES, PERMISSIONS } from "@tenson/shared";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createBullMQQueue, QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import { REDIS_KEY_PREFIXES } from "../../../src/lib/redis/namespaces";
import {
  detailSchema,
  historySchema,
  inspectionSchema,
  snapshotSchema,
} from "../../../src/modules/monitor/diagnostics/schema";
import { collectHostTelemetry } from "../../../src/modules/monitor/server/service";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";

const path = "/api/monitor/diagnostics/storage-inspections";
const snapshot = "/api/monitor/diagnostics/snapshot";
const lock = REDIS_KEY_PREFIXES.storageInspection + "lock";

describe("Storage inspections and diagnostic snapshots", () => {
  let h: ApiTestHarness;
  let admin: TestSession;
  let modified = new Date(0);
  const storage = createInMemoryObjectStorageClient({ now: () => modified });

  beforeAll(async () => {
    h = await createApiTestHarness({ seed: true, objectStorage: storage });
    admin = await h.signIn("admin", "Admin123!");
  }, 120_000);
  afterAll(async () => {
    await h?.dispose();
  });

  it("requires authentication and distinct diagnostic permissions", async () => {
    expect((await h.app.request(path)).status).toBe(401);
    await h.createUser({
      username: "diagnostics_none",
      name: "Reader",
      email: "reader@example.com",
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
    const user = await h.signIn("diagnostics_none", "Password123!");
    expect((await user.request(path)).status).toBe(403);
    expect((await user.json(path, "POST")).status).toBe(403);
    expect((await user.json(snapshot, "POST")).status).toBe(403);
  });

  it("holds a single lease across enqueue and execution and checks all shared bucket owners", async () => {
    const base = {
      originalName: "private-original.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1,
      createdBy: h.seeded!.superAdminUserId,
      deptId: h.seeded!.rootDepartment.id,
    };
    const files = await h.db
      .insert(schema.sysFiles)
      .values(
        FILE_BIZ_TYPE_VALUES.map((bizType, i) => ({
          ...base,
          bizType,
          objectKey: bizType + "/owned",
          status:
            i === 0
              ? ("pending_cleanup" as const)
              : i === 1
                ? ("quarantined" as const)
                : ("ready" as const),
        })),
      )
      .returning();
    await h.db.insert(schema.sysFiles).values({
      ...base,
      objectKey: "standalone/cleaned",
      status: "cleaned",
      bizType: "standalone",
    });
    await h.db.insert(schema.agentAttachmentDerivatives).values({
      fileId: files[0]!.id,
      purpose: "thumbnail",
      version: 1,
      objectKey: "agent-derivatives/image",
      status: "ready",
      sizeBytes: 1,
    });
    await h.db.insert(schema.agentMessages).values([
      {
        namespace: "transcript",
        key: "thread",
        revision: "1",
        blobs: { "0": "agent/results/result" },
      },
      {
        namespace: JSON.stringify(["owner", "objects"]),
        key: "blob",
        revision: "2",
        value: { etag: "owned" },
      },
      {
        namespace: JSON.stringify(["objects", "other"]),
        key: "other",
        revision: "3",
        value: { etag: "missing" },
        blobs: { "0": "agent/results/missing" },
      },
    ]);
    const put = (key: string) => storage.putObject({ key, body: "x", contentType: "text/plain" });
    const orphans = ["agent/blobs/missing", "agent/results/missing", "standalone/cleaned"];
    for (const key of [
      ...files.map((f) => f.objectKey),
      "agent-derivatives/image",
      "agent/results/result",
      "agent/blobs/owned",
      "archives/logs/historical",
      "external/data",
      ...orphans,
    ])
      await put(key);
    modified = new Date();
    await put("standalone/inflight");
    const head = vi.spyOn(storage, "headObject");
    const responses = await Promise.all([admin.json(path, "POST"), admin.json(path, "POST")]);
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([202, 409]);
    const { id } = inspectionSchema.parse(await responses.find((r) => r.status === 202)!.json());
    expect(await h.redis.get(lock)).toBe(id);
    await h.storageInspections.startWorker().waitUntilReady();
    await waitForCondition(async () => !(await h.redis.exists(lock)), 10000);
    const report = detailSchema.parse(await (await admin.request(path + "/" + id)).json());
    expect(report).toMatchObject({
      status: "completed",
      triggeredBy: h.seeded!.superAdminUserId,
      truncated: false,
      pendingCleanup: 1,
      quarantined: 1,
      summary: {
        managed: { count: 9, bytes: 9 },
        orphan: { count: 3, bytes: 3 },
        grace_period: { count: 1, bytes: 1 },
        unmanaged: { count: 1, bytes: 1 },
        retained: { count: 1, bytes: 1 },
      },
    });
    expect(head).not.toHaveBeenCalled();
    expect(storage.objects.size).toBe(15);
    expect(report.orphanSample.map((item) => item.key)).toEqual(orphans);
    const history = await (await admin.request(path)).json();
    expect(historySchema.parse(history).items[0]?.id).toBe(id);
    expect(JSON.stringify(history)).not.toContain("orphanSample");
    const sample = path + "/" + id + "/export";
    expect(await (await admin.request(sample)).json()).toEqual(report.orphanSample);
    expect(await (await admin.request(sample + "?format=csv")).text()).toContain(
      "standalone/cleaned,1,",
    );
    expect((await admin.request(path + "/" + randomUUID())).status).toBe(404);
    const [log] = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.statusCode, 202));
    expect(log?.action).toBe(PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT);
  });

  it("exports only operational aggregates, strips sensitive data and audits the download", async () => {
    const node = await collectHostTelemetry();
    const id = randomUUID();
    await h.redis.set(
      REDIS_KEY_PREFIXES.serverNodes + id,
      JSON.stringify({
        ...node,
        id,
        role: "worker",
        state: "running",
        host: { ...node.host, hostname: "private-host" },
        disks: [
          {
            mount: "/private/disk",
            fs: "private",
            type: "test",
            sizeBytes: 1,
            usedBytes: 0,
            availableBytes: 1,
            usagePercent: 0,
          },
        ],
      }),
    );
    const url = "https://private-host.example/webhook";
    const [subscription] = await h.db
      .insert(schema.sysWebhookSubscriptions)
      .values({
        name: "private-subscription",
        events: ["example"],
        url,
        secretEncrypted: "private-secret",
        secretPrefix: "private-prefix",
      })
      .returning();
    await h.db.insert(schema.sysWebhookDeliveries).values({
      id: randomUUID(),
      subscriptionId: subscription!.id,
      eventId: randomUUID(),
      eventType: "example",
      targetUrl: url,
      payload: { email: "pii@example.com" },
      status: "dead_letter",
    });
    const reportId = randomUUID();
    await h.db.insert(schema.sysStorageInspections).values({
      id: reportId,
      status: "failed",
      triggeredBy: h.seeded!.superAdminUserId,
      errorMessage: "private-error",
      orphanSample: [{ key: "private-object", sizeBytes: 1, lastModified: modified.toISOString() }],
    });
    const queue = createBullMQQueue(h.redis, QUEUE_NAMES.MAIL);
    try {
      await queue.add("private-job", { text: "private-body" });
      const headers = { "Idempotency-Key": randomUUID() };
      const response = await admin.json(snapshot, "POST", undefined, headers);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Content-Disposition")).toMatch(
        /attachment; filename=tenson-diagnostic-snapshot-\d+\.json/,
      );
      const raw = await response.text();
      for (const value of [
        TEST_SECRET,
        h.seeded!.superAdminUserId,
        url,
        reportId,
        "private-",
        "/private/disk",
        "pii@example.com",
        "standalone/",
        "hostname",
        "pid",
        "objectKey",
        "orphanSample",
      ])
        expect(raw).not.toContain(value);
      const body = snapshotSchema.parse(JSON.parse(raw));
      expect(body.nodes).toMatchObject([
        { role: "worker", status: "running", cpuUsagePercent: node.cpu.usagePercent },
      ]);
      expect(body.queues.map((q) => q.name).sort()).toEqual(Object.values(QUEUE_NAMES).sort());
      expect(body.database.migrations.count).toBeGreaterThan(0);
      expect(body.database.pool.max).toBe(h.pool.options.max);
      expect(body).toMatchObject({
        meta: { environment: "test" },
        settings: { enableEmbeddedWorkers: false, coldArchiveEnabled: false },
        health: {
          db: { status: "ok" },
          redis: { status: "ok" },
          s3: { status: "ok" },
          clamav: { status: "not_configured" },
        },
        storage: { latestInspection: { status: "failed" } },
        webhooks: {
          subscriptions: 1,
          deliveries24h: 1,
          deadLetterCount24h: 1,
          degraded: 1,
          unhealthy: 0,
        },
      });
      // Even an identical idempotency key must not replay a cached attachment.
      const again = await admin.json(snapshot, "POST", undefined, headers);
      expect(again.headers.get("content-disposition")).toContain("attachment");
      const logs = await h.db
        .select()
        .from(schema.sysAuditLogs)
        .where(like(schema.sysAuditLogs.action, "monitor:diagnostics:%"));
      expect(
        logs.filter((log) => log.action === PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT),
      ).toHaveLength(2);
      expect(logs).toContainEqual(
        expect.objectContaining({
          action: PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT,
          statusCode: 200,
          path: snapshot,
        }),
      );
      expect(JSON.stringify(logs)).not.toContain("private-");
    } finally {
      await queue.close();
    }
  });

  it("records a listing failure without exposing the SDK error and releases the lease", async () => {
    vi.spyOn(storage, "listObjects").mockRejectedValueOnce(new Error("private-endpoint"));
    await h.storageInspections.startWorker().waitUntilReady();
    const { id } = inspectionSchema.parse(await (await admin.json(path, "POST")).json());
    await waitForCondition(async () => !(await h.redis.exists(lock)), 10000);
    const report = await h.storageInspections.detail(id);
    expect(report.status).toBe("failed");
    expect(report.errorMessage).not.toContain("private-endpoint");
    expect(report.finishedAt).toBeInstanceOf(Date);
  });
});
