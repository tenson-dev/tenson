import { schema } from "@tenson/db";
import { DATA_SCOPES, type PermissionCode, PERMISSIONS, REDACTED_VALUE } from "@tenson/shared";
import { Worker } from "bullmq";
import { like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  QUEUE_NAMES,
} from "../../../src/lib/infra/bullmq";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const base = "/api/monitor/queues";

describe("Queue operations without embedded Workers", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let viewer: TestSession;
  let operator: TestSession;

  async function signInWith(username: string, permissionCodes: PermissionCode[]) {
    const role = await admin.json("/api/roles", "POST", {
      name: username,
      code: username,
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes,
      customDeptIds: [],
    });
    expect(role.status).toBe(201);
    const user = await admin.json("/api/users", "POST", {
      username,
      name: username,
      email: username + "@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [((await role.json()) as { id: number }).id],
    });
    expect(user.status).toBe(201);
    return harness.signIn(username, "Password123!");
  }

  beforeAll(async () => {
    // As in the ENABLE_EMBEDDED_WORKERS=false host, never call runtime.startWorkers().
    harness = await createApiTestHarness({ seed: true });
    admin = await harness.signIn("admin", "Admin123!");
    viewer = await signInWith("queue_viewer", [PERMISSIONS.MONITOR_QUEUE_LIST]);
    operator = await signInWith("queue_operator", [
      PERMISSIONS.MONITOR_QUEUE_LIST,
      PERMISSIONS.MONITOR_QUEUE_OPERATE,
    ]);
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("reports every queue independently of producer registration with the standard API CSP", async () => {
    expect((await harness.app.request(base)).status).toBe(401);
    const unauthorized = await signInWith("scheduled_reader", [PERMISSIONS.MONITOR_JOB_LIST]);
    expect((await unauthorized.request(base)).status).toBe(403);
    expect((await unauthorized.request(base + "/mail/jobs")).status).toBe(403);
    const response = await viewer.request(base);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("object-src 'none'");
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    const { items } = (await response.json()) as { items: { name: string }[] };
    expect(items.map((queue) => queue.name).sort()).toEqual(Object.values(QUEUE_NAMES).sort());
    expect(harness.jobsModule.queueRegistry.get("file-scans")).toBeUndefined();
    expect((await admin.request(base + "/unknown/jobs")).status).toBe(400);
    expect((await viewer.request(base + "/mail/jobs?status=dead_letter")).status).toBe(400);
    expect((await admin.request(base + "/api/queues")).status).toBe(404);
  });

  it("preserves native waiting counts when paused and audits only authorized writes", async () => {
    const queue = createBullMQQueue(harness.redis, QUEUE_NAMES.AGENT_APPROVALS);
    const path = base + "/agent-approvals";
    try {
      await queue.add("resume", { id: "approval", sessionId: "secret-session", key: "secret-key" });
      const response = await viewer.request(path + "/jobs?status=waiting");
      const jobs = await response.json();
      expect(jobs).toMatchObject({
        items: [{ status: "waiting", safeSummary: { id: "approval" } }],
      });
      expect(JSON.stringify(jobs)).not.toMatch(/secret-session|secret-key|sessionId|"data"/);
      const allJobs = await (await viewer.request(path + "/jobs")).json();
      expect(allJobs).toMatchObject({
        total: 1,
        items: [{ status: "waiting", safeSummary: { id: "approval" } }],
      });
      for (const operation of ["/pause", "/resume", "/jobs/1/retry", "/jobs/retry-batch"]) {
        expect((await viewer.json(path + operation, "POST", {})).status).toBe(403);
      }
      expect((await operator.json(path + "/pause", "POST")).status).toBe(200);
      expect(await queue.isPaused()).toBe(true);
      expect(await (await viewer.request(base)).json()).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({
            name: "agent-approvals",
            paused: true,
            counts: expect.objectContaining({ paused: 0, waiting: 1 }),
          }),
        ]),
      });
      expect((await operator.json(path + "/resume", "POST")).status).toBe(200);
      expect(await queue.isPaused()).toBe(false);
      const logs = await harness.db
        .select()
        .from(schema.sysAuditLogs)
        .where(like(schema.sysAuditLogs.action, "monitor:queue:%"));
      expect(
        logs
          .filter((log) => log.path.startsWith(path))
          .map((log) => log.action)
          .sort(),
      ).toEqual(["monitor:queue:pause", "monitor:queue:resume"]);
    } finally {
      await queue.close();
    }
  });

  it("rejects single and filtered retries for database-managed queues", async () => {
    for (const name of ["file-scans", "webhook-deliveries", "export-jobs", "import-jobs"]) {
      const jobs = base + "/" + name + "/jobs";
      expect((await operator.json(jobs + "/1/retry", "POST")).status).toBe(409);
      expect((await operator.json(jobs + "/retry-batch", "POST", { filters: {} })).status).toBe(
        409,
      );
    }
  });

  it("paginates redacted failures and retries only the bounded failed selection", async () => {
    const queue = createBullMQQueue(harness.redis, QUEUE_NAMES.AGENT_AUDIT);
    const path = base + "/agent-audit/jobs";
    const worker = new Worker(
      queue.name,
      async () => {
        throw new Error("timeout password=private-token " + "x".repeat(2048));
      },
      {
        prefix: BULLMQ_KEY_PREFIX,
        connection: createBullMQConnectionOptions(harness.redis),
        concurrency: 12,
      },
    );
    try {
      const createdFrom = new Date(Date.now() - 1000).toISOString();
      const jobs = await queue.addBulk(
        Array.from({ length: 202 }, (_, index) => ({
          name: index === 0 ? "other" : "audit",
          data: { agentId: "copilot", ipAddress: "192.0.2.8", payload: { text: "private-text" } },
        })),
      );
      await waitForCondition(async () => (await queue.getFailedCount()) === 202, 15_000);
      await worker.close();
      const filters = {
        jobName: "audit",
        errorKeyword: "TIMEOUT",
        createdFrom,
        createdTo: new Date().toISOString(),
      };
      const query = new URLSearchParams({ ...filters, page: "2", pageSize: "1", status: "failed" });
      const response = await viewer.request(path + "?" + query.toString());
      const body = (await response.json()) as {
        items: { failedReason: string; stacktrace: string[] }[];
      };
      expect(body).toMatchObject({
        total: 201,
        page: 2,
        items: [{ safeSummary: { agentId: "copilot" } }],
      });
      expect(JSON.stringify(body)).not.toMatch(
        /private-token|private-text|192\.0\.2\.8|"data"|ipAddress|payload/,
      );
      expect(body.items[0]!.failedReason).toContain(REDACTED_VALUE);
      expect(body.items[0]!.failedReason.length).toBeLessThanOrEqual(512);
      expect(body.items[0]!.stacktrace[0]).toContain(REDACTED_VALUE);
      expect(body.items[0]!.stacktrace[0]!.length).toBeLessThanOrEqual(1024);
      expect(
        await (await viewer.request(path + "?errorKeyword=private-token")).json(),
      ).toMatchObject({ total: 0 });
      const batch = path + "/retry-batch";
      expect(
        (await operator.json(batch, "POST", { jobIds: jobs.map((job) => job.id) })).status,
      ).toBe(400);
      const retried = await operator.json(batch, "POST", { filters });
      expect(await retried.json()).toEqual({
        retried: 200,
        skipped: 0,
        failed: 0,
        truncated: true,
      });
      expect(await queue.getFailedCount()).toBe(2);
      const single = path + "/" + jobs[0]!.id + "/retry";
      expect((await operator.json(single, "POST")).status).toBe(200);
      expect((await operator.json(single, "POST")).status).toBe(409);
      const [remaining] = await queue.getFailed();
      const selected = await operator.json(batch, "POST", {
        jobIds: [jobs[0]!.id, remaining!.id, "missing"],
      });
      expect(await selected.json()).toEqual({
        retried: 1,
        skipped: 2,
        failed: 0,
        truncated: false,
      });
      expect(await queue.getWaitingCount()).toBe(202);
      const logs = await harness.db
        .select()
        .from(schema.sysAuditLogs)
        .where(like(schema.sysAuditLogs.action, "monitor:queue:retry%"));
      expect(logs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: "monitor:queue:retry", path: single, statusCode: 200 }),
          expect.objectContaining({
            action: "monitor:queue:retry-batch",
            path: batch,
            statusCode: 200,
            payload: expect.objectContaining({ meta: expect.objectContaining({ retried: 200 }) }),
          }),
        ]),
      );
      expect(JSON.stringify(logs)).not.toContain("TIMEOUT");
    } finally {
      await worker.close();
      await queue.close();
    }
  }, 30_000);
});
