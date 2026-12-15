import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@workspace/db";
import { DATA_SCOPES, WEBHOOK_HEADERS } from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { verifyWebhookSignature } from "../../../src/modules/webhooks/signing";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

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
});
