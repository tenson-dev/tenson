import { execFile } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";

import { createFieldCryptoKeyRing, schema } from "@workspace/db";
import { DATA_SCOPES, REDACTED_VALUE, WEBHOOK_HEADERS } from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { verifyWebhookSignature } from "../../../src/modules/webhooks/signing";
import { createWebhookDeliveriesWorker } from "../../../src/modules/webhooks/worker";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";

interface ReceivedWebhookRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly rawBody: string;
}

async function startTestWebhookReceiver(
  handler: (req: ReceivedWebhookRequest, res: ServerResponse) => void,
): Promise<{
  url: string;
  requests: ReceivedWebhookRequest[];
  close: () => Promise<void>;
}> {
  const requests: ReceivedWebhookRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const record: ReceivedWebhookRequest = {
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: req.headers,
        rawBody: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(record);
      handler(record, res);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/hooks`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("Outbound Webhooks — SSRF Guard, HMAC-SHA256 Signing, Retries, Dead-Letter & Replay", () => {
  let harness: ApiTestHarness | undefined;
  let receiverClose: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await receiverClose?.();
    receiverClose = undefined;
    await harness?.dispose();
    harness = undefined;
  });

  it("blocks private, loopback, link-local metadata, credentialed, and non-HTTP(S) URLs against SSRF", async () => {
    harness = await createApiTestHarness({ seed: true });
    const admin = await harness.signIn("admin", "Admin123!");

    const blockedUrls = [
      "http://127.0.0.1:8080/hook",
      "http://localhost/hook",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/internal",
      "http://192.168.1.10/internal",
      "http://[::1]/hook",
      "https://user:pass@hooks.example.com/events",
      "https://printer.local/hook",
      "ftp://hooks.example.com/events",
    ];

    for (const url of blockedUrls) {
      const res = await admin.json("/api/webhooks", "POST", {
        name: "Blocked Target",
        url,
        events: ["user.created"],
      });
      expect(res.status, `Expected SSRF block for ${url}`).toBe(400);
    }
  });

  it("signs domain events with HMAC-SHA256, encrypts & redacts secrets, rotates secrets, and refuses 302 redirects", async () => {
    let responseMode: "ok" | "redirect" = "ok";
    const receiver = await startTestWebhookReceiver((_req, res) => {
      if (responseMode === "redirect") {
        res.statusCode = 302;
        res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
        res.end("redirect");
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
    receiverClose = receiver.close;

    harness = await createApiTestHarness({
      seed: true,
      webhooks: {
        retryBaseDelayMs: 100,
        urlValidation: { allowPrivateTargets: true },
      },
    });
    const worker = harness.webhooksModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");

    // 1. Create subscription -> one-time signingSecret returned with Cache-Control: no-store
    const createRes = await admin.json("/api/webhooks", "POST", {
      name: "Security SIEM",
      url: receiver.url,
      events: ["user.created", "notice.published"],
      maxAttempts: 2,
      timeoutMs: 5000,
    });
    expect(createRes.status).toBe(201);
    expect(createRes.headers.get("cache-control")).toBe("no-store");
    const created = (await createRes.json()) as {
      id: number;
      signingSecret: string;
      secretPrefix: string;
    };
    expect(created.signingSecret).toMatch(/^whsec_/);
    expect(created.secretPrefix).toMatch(/^whsec_\*{4}/);

    // List endpoint must NOT leak signingSecret
    const listRes = await admin.request("/api/webhooks");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<Record<string, unknown>> };
    expect(listBody.items[0]?.signingSecret).toBeUndefined();
    expect(listBody.items[0]?.secretPrefix).toBe(created.secretPrefix);

    // DB stores AES-256-GCM ciphertext, never plaintext secret
    const [dbSub] = await harness.db
      .select()
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, created.id));
    expect(dbSub?.secretEncrypted).not.toContain(created.signingSecret);

    // Audit Log must never contain plaintext signingSecret
    const [createAudit] = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "system:webhook:create"))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(1);
    expect(JSON.stringify(createAudit?.payload ?? {})).not.toContain(created.signingSecret);

    // 2. Trigger real domain event: create a User -> automatic signed delivery
    const userRes = await admin.json("/api/users", "POST", {
      username: "webhook_user_1",
      name: "Webhook User",
      email: "webhook_user_1@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(userRes.status).toBe(201);

    await waitForCondition(() => receiver.requests.length >= 1, 15_000);
    const firstDeliveryReq = receiver.requests[0]!;
    const sigHeader = String(firstDeliveryReq.headers[WEBHOOK_HEADERS.SIGNATURE] ?? "");
    const eventHeader = String(firstDeliveryReq.headers[WEBHOOK_HEADERS.EVENT] ?? "");
    const deliveryIdHeader = String(firstDeliveryReq.headers[WEBHOOK_HEADERS.DELIVERY_ID] ?? "");
    const timestampHeader = String(firstDeliveryReq.headers[WEBHOOK_HEADERS.TIMESTAMP] ?? "");

    expect(eventHeader).toBe("user.created");
    expect(deliveryIdHeader.length).toBeGreaterThan(0);
    expect(/^\d+$/.test(timestampHeader)).toBe(true);
    expect(verifyWebhookSignature(created.signingSecret, sigHeader, firstDeliveryReq.rawBody)).toBe(
      true,
    );
    expect(verifyWebhookSignature("whsec_wrong", sigHeader, firstDeliveryReq.rawBody)).toBe(false);

    const parsedBody = JSON.parse(firstDeliveryReq.rawBody) as {
      event: string;
      data: { username: string };
    };
    expect(parsedBody.event).toBe("user.created");
    expect(parsedBody.data.username).toBe("webhook_user_1");

    await waitForCondition(async () => {
      const [row] = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, deliveryIdHeader));
      return row?.status === "succeeded";
    }, 10_000);

    // 3. Rotate signing secret -> old secret fails verification, new secret passes
    const rotateRes = await admin.json(`/api/webhooks/${created.id}/rotate-secret`, "POST");
    expect(rotateRes.status).toBe(200);
    expect(rotateRes.headers.get("cache-control")).toBe("no-store");
    const rotated = (await rotateRes.json()) as { signingSecret: string };
    expect(rotated.signingSecret).toMatch(/^whsec_/);
    expect(rotated.signingSecret).not.toBe(created.signingSecret);

    const testRes = await admin.json(`/api/webhooks/${created.id}/test`, "POST");
    expect(testRes.status).toBe(202);
    await waitForCondition(() => receiver.requests.length >= 2, 15_000);
    const secondReq = receiver.requests[1]!;
    const secondSig = String(secondReq.headers[WEBHOOK_HEADERS.SIGNATURE] ?? "");
    expect(verifyWebhookSignature(created.signingSecret, secondSig, secondReq.rawBody)).toBe(false);
    expect(verifyWebhookSignature(rotated.signingSecret, secondSig, secondReq.rawBody)).toBe(true);

    // 4. 302 redirect must NOT be followed and must fail into dead_letter
    responseMode = "redirect";
    const redirectTestRes = await admin.json(`/api/webhooks/${created.id}/test`, "POST");
    expect(redirectTestRes.status).toBe(202);
    const redirectDelivery = (await redirectTestRes.json()) as { id: string };

    await waitForCondition(async () => {
      const [row] = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, redirectDelivery.id));
      return row?.status === "dead_letter";
    }, 15_000);

    const [redirectRow] = await harness.db
      .select()
      .from(schema.sysWebhookDeliveries)
      .where(eq(schema.sysWebhookDeliveries.id, redirectDelivery.id));
    expect(redirectRow?.lastStatusCode).toBe(302);
    expect(redirectRow?.lastError).toMatch(/redirect/i);
  });

  it("retries failed deliveries with backoff into dead_letter and supports audited manual replay", async () => {
    let statusCode = 500;
    const receiver = await startTestWebhookReceiver((_req, res) => {
      res.statusCode = statusCode;
      res.end(statusCode === 200 ? "recovered-ok" : "upstream-failure");
    });
    receiverClose = receiver.close;

    harness = await createApiTestHarness({
      seed: true,
      webhooks: {
        retryBaseDelayMs: 80,
        urlValidation: { allowPrivateTargets: true },
      },
    });
    const worker = harness.webhooksModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");
    const createRes = await admin.json("/api/webhooks", "POST", {
      name: "Flaky Receiver",
      url: receiver.url,
      events: ["role.created"],
      maxAttempts: 2,
      timeoutMs: 3000,
    });
    expect(createRes.status).toBe(201);
    const sub = (await createRes.json()) as { id: number };

    // Trigger domain event while receiver returns 500 -> should exhaust 2 attempts -> dead_letter
    const roleRes = await admin.json("/api/roles", "POST", {
      code: "flaky_webhook_role",
      name: "Flaky Role",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [],
    });
    expect(roleRes.status).toBe(201);

    let initialDeliveryId = "";
    await waitForCondition(async () => {
      const rows = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.subscriptionId, sub.id));
      const row = rows[0];
      if (row) initialDeliveryId = row.id;
      return row?.status === "dead_letter";
    }, 15_000);

    const [deadRow] = await harness.db
      .select()
      .from(schema.sysWebhookDeliveries)
      .where(eq(schema.sysWebhookDeliveries.id, initialDeliveryId));
    expect(deadRow?.attemptCount).toBe(2);
    expect(deadRow?.lastStatusCode).toBe(500);
    expect(deadRow?.responseExcerpt).toContain("upstream-failure");

    const [subAfterFail] = await harness.db
      .select()
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, sub.id));
    expect(subAfterFail?.consecutiveFailures).toBeGreaterThanOrEqual(1);

    // Recover receiver -> manually replay dead-letter delivery
    statusCode = 200;
    const replayRes = await admin.json(
      `/api/webhooks/deliveries/${initialDeliveryId}/replay`,
      "POST",
    );
    expect(replayRes.status).toBe(202);
    const replayed = (await replayRes.json()) as { id: string; replayedFromId: string | null };
    expect(replayed.replayedFromId).toBe(initialDeliveryId);

    await waitForCondition(async () => {
      const [row] = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, replayed.id));
      return row?.status === "succeeded";
    }, 15_000);

    // Verify delivery detail endpoint returns payload + responseExcerpt
    const detailRes = await admin.request(`/api/webhooks/deliveries/${replayed.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      status: string;
      responseExcerpt: string | null;
      payload: Record<string, unknown>;
      replayedFromId: string | null;
    };
    expect(detail.status).toBe("succeeded");
    expect(detail.responseExcerpt).toContain("recovered-ok");
    expect(detail.replayedFromId).toBe(initialDeliveryId);
    expect(detail.payload.event).toBe("role.created");

    // Verify consecutiveFailures reset to 0 after successful replay
    const [subAfterRecover] = await harness.db
      .select()
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, sub.id));
    expect(subAfterRecover?.consecutiveFailures).toBe(0);

    // Verify manual replay is recorded in Audit Log
    const replayAudits = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "system:webhook:replay"));
    expect(replayAudits.length).toBeGreaterThanOrEqual(1);
  });

  it("never stores webhook signing secrets in Redis idempotency cache, pins resolved IP, stops retries/replay when disabled, retries timeouts, and recovers orphaned pending rows", async () => {
    let mode: "timeout-then-ok" | "always-503" | "ok" = "timeout-then-ok";
    let requestCount = 0;
    const receiver = await startTestWebhookReceiver((_req, res) => {
      requestCount += 1;
      if (mode === "timeout-then-ok" && requestCount === 1) {
        // Hold open longer than timeoutMs (1000ms) so AbortSignal.timeout fires
        setTimeout(() => {
          if (!res.writableEnded) {
            res.statusCode = 200;
            res.end("too-late");
          }
        }, 1_500);
        return;
      }
      if (mode === "always-503") {
        res.statusCode = 503;
        res.end("temporarily-unavailable");
        return;
      }
      res.statusCode = 200;
      res.end("ok");
    });
    receiverClose = receiver.close;

    const receiverPort = new URL(receiver.url).port;
    const pinnedHostnameUrl = `http://hooks.example.test:${receiverPort}/hooks`;
    let dnsDown = false;

    harness = await createApiTestHarness({
      seed: true,
      webhooks: {
        retryBaseDelayMs: 350,
        pendingStaleMs: 50,
        pendingSweepIntervalMs: 150,
        urlValidation: {
          allowPrivateTargets: true,
          lookup: async (hostname) => {
            if (dnsDown) {
              throw new Error(`getaddrinfo ENOTFOUND ${hostname}`);
            }
            expect(hostname).toBe("hooks.example.test");
            return [{ address: "127.0.0.1" }];
          },
        },
      },
    });
    const worker = harness.webhooksModule.startWorker();
    await worker.waitUntilReady();

    const admin = await harness.signIn("admin", "Admin123!");

    // 1. Create & rotate with Idempotency-Key -> same-key retries never duplicate writes,
    //    Redis never caches plaintext signingSecret, and replay returns redacted safe response.
    const createPayload = {
      name: "Pinned Host Hook",
      url: pinnedHostnameUrl,
      events: ["role.created"],
      maxAttempts: 2,
      timeoutMs: 1_000,
    };
    const createRes = await admin.json("/api/webhooks", "POST", createPayload, {
      "Idempotency-Key": "webhook-idem-create-1",
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: number;
      secretPrefix: string;
      signingSecret: string;
    };

    const createReplayRes = await admin.json("/api/webhooks", "POST", createPayload, {
      "Idempotency-Key": "webhook-idem-create-1",
    });
    expect(createReplayRes.status).toBe(201);
    expect(createReplayRes.headers.get("idempotency-replayed")).toBe("true");
    expect(createReplayRes.headers.get("cache-control")).toBe("no-store");
    const createReplayed = (await createReplayRes.json()) as {
      id: number;
      secretPrefix: string;
      signingSecret: string;
    };
    expect(createReplayed.id).toBe(created.id);
    expect(createReplayed.secretPrefix).toBe(created.secretPrefix);
    expect(createReplayed.signingSecret).toBe(REDACTED_VALUE);
    const subsAfterReplay = await harness.db
      .select({ id: schema.sysWebhookSubscriptions.id })
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.name, "Pinned Host Hook"));
    expect(subsAfterReplay).toHaveLength(1);

    const rotateRes = await admin.json(
      `/api/webhooks/${created.id}/rotate-secret`,
      "POST",
      undefined,
      { "Idempotency-Key": "webhook-idem-rotate-1" },
    );
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as {
      id: number;
      secretPrefix: string;
      signingSecret: string;
    };

    const rotateReplayRes = await admin.json(
      `/api/webhooks/${created.id}/rotate-secret`,
      "POST",
      undefined,
      { "Idempotency-Key": "webhook-idem-rotate-1" },
    );
    expect(rotateReplayRes.status).toBe(200);
    expect(rotateReplayRes.headers.get("idempotency-replayed")).toBe("true");
    expect(rotateReplayRes.headers.get("cache-control")).toBe("no-store");
    const rotateReplayed = (await rotateReplayRes.json()) as {
      id: number;
      secretPrefix: string;
      signingSecret: string;
    };
    expect(rotateReplayed.id).toBe(created.id);
    expect(rotateReplayed.secretPrefix).toBe(rotated.secretPrefix);
    expect(rotateReplayed.signingSecret).toBe(REDACTED_VALUE);

    const idemKeys = await harness.redis.keys("*idem*");
    const cachedValues = idemKeys.length > 0 ? await harness.redis.mget(...idemKeys) : [];
    const serializedCache = cachedValues.filter(Boolean).join("\n");
    expect(serializedCache).not.toContain(created.signingSecret);
    expect(serializedCache).not.toContain(rotated.signingSecret);

    // 2. Timeout on attempt 1 retries and succeeds on attempt 2 using pinned IP + original Host header
    //    and verifies the FIRST rotated secret is still active (idempotent retry did not re-rotate).
    const roleRes = await admin.json("/api/roles", "POST", {
      code: "timeout_retry_role",
      name: "Timeout Retry Role",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [],
    });
    expect(roleRes.status).toBe(201);

    await waitForCondition(async () => {
      const rows = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.subscriptionId, created.id));
      return rows[0]?.status === "succeeded";
    }, 15_000);
    expect(receiver.requests.length).toBeGreaterThanOrEqual(2);
    expect(receiver.requests[1]?.headers.host).toBe(`hooks.example.test:${receiverPort}`);
    expect(
      verifyWebhookSignature(
        rotated.signingSecret,
        String(receiver.requests[1]?.headers[WEBHOOK_HEADERS.SIGNATURE] ?? ""),
        receiver.requests[1]!.rawBody,
      ),
    ).toBe(true);

    // 3. Disable subscription during retry backoff even when target DNS is failing and Admin form
    //    sends back the unchanged URL; stops subsequent attempts and blocks manual replay.
    mode = "always-503";
    const beforeDisableRequests = receiver.requests.length;
    const role2Res = await admin.json("/api/roles", "POST", {
      code: "disable_backoff_role",
      name: "Disable Backoff Role",
      dataScope: DATA_SCOPES.SELF,
      permissionCodes: [],
    });
    expect(role2Res.status).toBe(201);

    await waitForCondition(() => receiver.requests.length > beforeDisableRequests, 10_000);
    dnsDown = true;
    const disableRes = await admin.json(`/api/webhooks/${created.id}`, "PATCH", {
      name: "Pinned Host Hook",
      url: pinnedHostnameUrl,
      events: ["role.created"],
      enabled: false,
      timeoutMs: 1_000,
      maxAttempts: 2,
    });
    expect(disableRes.status).toBe(200);
    const [disabledSub] = await harness.db
      .select({ enabled: schema.sysWebhookSubscriptions.enabled })
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, created.id));
    expect(disabledSub?.enabled).toBe(false);

    // Changing URL to a different unresolvable host while DNS is down must still be rejected
    const badUrlChangeRes = await admin.json(`/api/webhooks/${created.id}`, "PATCH", {
      url: `http://other-down-host.example.test:${receiverPort}/hooks`,
    });
    expect(badUrlChangeRes.status).toBe(400);
    dnsDown = false;

    let disabledDeliveryId = "";
    await waitForCondition(async () => {
      const rows = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.subscriptionId, created.id))
        .orderBy(desc(schema.sysWebhookDeliveries.createdAt));
      const latest = rows[0];
      if (latest) disabledDeliveryId = latest.id;
      return latest?.status === "dead_letter";
    }, 10_000);

    // Receiver must NOT receive a second request after disable
    expect(receiver.requests.length).toBe(beforeDisableRequests + 1);

    // Manual replay while disabled must be rejected with 400
    const blockedReplay = await admin.json(
      `/api/webhooks/deliveries/${disabledDeliveryId}/replay`,
      "POST",
    );
    expect(blockedReplay.status).toBe(400);

    // 4. Re-enable and verify orphaned `pending` delivery is recovered by outbox sweep
    mode = "ok";
    expect(
      (await admin.json(`/api/webhooks/${created.id}`, "PATCH", { enabled: true })).status,
    ).toBe(200);
    const orphanId = "orphan-pending-delivery-test";
    await harness.db.insert(schema.sysWebhookDeliveries).values({
      id: orphanId,
      subscriptionId: created.id,
      eventType: "webhook.test",
      eventId: "orphan-event-1",
      targetUrl: pinnedHostnameUrl,
      payload: { id: "orphan-event-1", event: "webhook.test", data: { orphan: true } },
      status: "pending",
      attemptCount: 0,
      maxAttempts: 2,
      createdAt: new Date(Date.now() - 1_000),
    });

    // Automatic periodic outbox sweep picks up the orphaned pending delivery without manual intervention
    await waitForCondition(async () => {
      const [row] = await harness!.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, orphanId));
      return row?.status === "succeeded";
    }, 10_000);
  }, 30_000);

  it("recovers pending deliveries after a PostgreSQL outage even when BullMQ retains a failed job with the same jobId", async () => {
    let receiverStatus = 500;
    const receiver = await startTestWebhookReceiver((_req, res) => {
      res.statusCode = receiverStatus;
      res.end(receiverStatus === 200 ? "recovered-after-pg-outage" : "still-failing");
    });
    receiverClose = receiver.close;

    harness = await createApiTestHarness({
      seed: true,
      webhooks: {
        retryBaseDelayMs: 40,
        pendingStaleMs: 10,
        pendingSweepIntervalMs: 60_000,
        urlValidation: { allowPrivateTargets: true },
      },
    });
    const admin = await harness.signIn("admin", "Admin123!");
    const createRes = await admin.json("/api/webhooks", "POST", {
      name: "PG Outage Recovery Hook",
      url: receiver.url,
      events: ["role.created"],
      maxAttempts: 2,
      timeoutMs: 3_000,
    });
    expect(createRes.status).toBe(201);
    const sub = (await createRes.json()) as { id: number };

    // Simulate a Worker whose PG connection is temporarily down when the BullMQ job runs
    let pgOutage = true;
    const flakyDb = new Proxy(harness.db, {
      get(target, prop, receiverProxy) {
        if (pgOutage && prop === "select") {
          return () => {
            throw new Error("Simulated PostgreSQL connection refusal");
          };
        }
        return Reflect.get(target, prop, receiverProxy);
      },
    });

    const outageWorker = createWebhookDeliveriesWorker({
      db: flakyDb,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
      queue: harness.webhooksModule.queue,
      queueName: harness.webhooksModule.queue.queueName,
      prefix: harness.webhooksModule.queue.prefix,
      retryBaseDelayMs: 40,
      pendingStaleMs: 0,
      pendingSweepIntervalMs: 60_000,
      urlValidation: { allowPrivateTargets: true },
    });
    await outageWorker.waitUntilReady();

    try {
      const roleRes = await admin.json("/api/roles", "POST", {
        code: "pg_outage_recovery_role",
        name: "PG Outage Recovery Role",
        dataScope: DATA_SCOPES.SELF,
        permissionCodes: [],
      });
      expect(roleRes.status).toBe(201);

      const [pendingDelivery] = await harness.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.subscriptionId, sub.id));
      expect(pendingDelivery).toBeDefined();
      const jobId = `webhook-delivery-${pendingDelivery!.id}`;

      // Wait until BullMQ exhausts its 2 attempts during the PG outage and retains the `failed` job
      await waitForCondition(async () => {
        const job = await harness!.webhooksModule.queue.getQueue().getJob(jobId);
        return Boolean(job && (await job.isFailed()));
      }, 10_000);

      const [stillPending] = await harness.db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, pendingDelivery!.id));
      expect(stillPending?.status).toBe("pending");
      expect(receiver.requests).toHaveLength(0);

      // PostgreSQL recovers: outbox sweep removes the retained failed BullMQ job and re-enqueues it
      pgOutage = false;
      const recovered = await outageWorker.recoverPendingDeliveries();
      expect(recovered).toBeGreaterThanOrEqual(1);

      // Receiver returns 500 -> delivery actually executes 2 attempts and lands in `dead_letter`
      await waitForCondition(async () => {
        const [row] = await harness!.db
          .select()
          .from(schema.sysWebhookDeliveries)
          .where(eq(schema.sysWebhookDeliveries.id, pendingDelivery!.id));
        return row?.status === "dead_letter";
      }, 15_000);
      expect(receiver.requests.length).toBe(2);

      // Once in `dead_letter`, manual replay succeeds when the receiver recovers
      receiverStatus = 200;
      const replayRes = await admin.json(
        `/api/webhooks/deliveries/${pendingDelivery!.id}/replay`,
        "POST",
      );
      expect(replayRes.status).toBe(202);
      const replayed = (await replayRes.json()) as { id: string };

      await waitForCondition(async () => {
        const [row] = await harness!.db
          .select()
          .from(schema.sysWebhookDeliveries)
          .where(eq(schema.sysWebhookDeliveries.id, replayed.id));
        return row?.status === "succeeded";
      }, 15_000);
      expect(receiver.requests.length).toBe(3);
    } finally {
      await outageWorker.close();
    }
  }, 30_000);

  it("rotates webhook signing secrets via db:reencrypt CLI so retiring the old key preserves delivery", async () => {
    const AES_V1 = "11".repeat(32);
    const AES_V2 = "22".repeat(32);
    const INDEX_V1 = "33".repeat(32);
    const INDEX_V2 = "44".repeat(32);

    const receiver = await startTestWebhookReceiver((_req, res) => {
      res.statusCode = 200;
      res.end("rotated-ok");
    });
    receiverClose = receiver.close;

    harness = await createApiTestHarness({
      seed: true,
      fieldCryptoKeyRing: createFieldCryptoKeyRing({
        primaryVersion: "v1",
        primaryKeyHex: AES_V1,
        blindIndexVersion: "v1",
        blindIndexKeyHex: INDEX_V1,
      }),
      webhooks: {
        retryBaseDelayMs: 80,
        urlValidation: { allowPrivateTargets: true },
      },
    });
    const admin = await harness.signIn("admin", "Admin123!");

    const createRes = await admin.json("/api/webhooks", "POST", {
      name: "Key Rotation Hook",
      url: receiver.url,
      events: ["user.created"],
      maxAttempts: 2,
      timeoutMs: 3000,
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: number; signingSecret: string };

    const [beforeRow] = await harness.db
      .select({ secretEncrypted: schema.sysWebhookSubscriptions.secretEncrypted })
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, created.id));
    expect(beforeRow?.secretEncrypted.startsWith("v1:aad1:")).toBe(true);

    const runCli = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", "tsx", "src/scripts/reencrypt-fields.ts", ...args],
        {
          env: {
            ...process.env,
            NODE_ENV: "test",
            DATABASE_URL: harness!.databaseUrl,
            FIELD_ENCRYPTION_KEY: AES_V2,
            FIELD_ENCRYPTION_KEY_VERSION: "v2",
            FIELD_ENCRYPTION_LEGACY_KEYS: `v1:${AES_V1}`,
            BLIND_INDEX_KEY: INDEX_V2,
            BLIND_INDEX_KEY_VERSION: "v2",
            BLIND_INDEX_BITS: "16",
            BLIND_INDEX_SECONDARY_KEY: `v1:16:${INDEX_V1}`,
            FIELD_CRYPTO_ALLOW_LEGACY_FORMATS: "true",
          },
        },
      );
      return stdout
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              target?: string;
              scanned: number;
              changed: number;
              complete: boolean;
            },
        );
    };

    const dryBefore = await runCli("--dry-run");
    expect(dryBefore.find((r) => r.target === "webhooks")).toMatchObject({
      scanned: 1,
      changed: 1,
      complete: true,
    });

    const rotated = await runCli();
    expect(rotated.find((r) => r.target === "webhooks")).toMatchObject({
      scanned: 1,
      changed: 1,
      complete: true,
    });

    const [afterRow] = await harness.db
      .select({ secretEncrypted: schema.sysWebhookSubscriptions.secretEncrypted })
      .from(schema.sysWebhookSubscriptions)
      .where(eq(schema.sysWebhookSubscriptions.id, created.id));
    expect(afterRow?.secretEncrypted.startsWith("v2:aad1:")).toBe(true);

    const dryAfter = await runCli("--dry-run");
    expect(dryAfter.find((r) => r.target === "webhooks")).toMatchObject({
      scanned: 1,
      changed: 0,
      complete: true,
    });

    // Boot v2-only runtime (v1 retired!) -> worker decrypts rotated secret and receiver verifies HMAC
    const v2App = createAppWithRuntime({
      pool: harness.pool,
      db: harness.db,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
      trustedOrigins: [TEST_BASE_URL],
      fieldCryptoKeyRing: createFieldCryptoKeyRing({
        primaryVersion: "v2",
        primaryKeyHex: AES_V2,
        blindIndexVersion: "v2",
        blindIndexKeyHex: INDEX_V2,
        allowLegacyFormats: false,
      }),
      webhooks: {
        retryBaseDelayMs: 80,
        urlValidation: { allowPrivateTargets: true },
      },
    });
    try {
      const v2Worker = v2App.runtime.webhooksModule.startWorker();
      await v2Worker.waitUntilReady();
      const testRes = await admin.json(`/api/webhooks/${created.id}/test`, "POST");
      expect(testRes.status).toBe(202);
      const delivery = (await testRes.json()) as { id: string };

      await waitForCondition(async () => {
        const [row] = await harness!.db
          .select()
          .from(schema.sysWebhookDeliveries)
          .where(eq(schema.sysWebhookDeliveries.id, delivery.id));
        return row?.status === "succeeded";
      }, 15_000);

      const req = receiver.requests.at(-1)!;
      const sig = String(req.headers[WEBHOOK_HEADERS.SIGNATURE] ?? "");
      expect(verifyWebhookSignature(created.signingSecret, sig, req.rawBody)).toBe(true);
    } finally {
      await v2App.runtime.close();
    }
  }, 60_000);
});
