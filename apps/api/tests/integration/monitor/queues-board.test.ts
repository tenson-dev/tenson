import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { REDIS_KEY_PREFIXES } from "../../../src/lib/redis-namespaces";
import { createBullMQQueue, QUEUE_NAMES } from "../../../src/modules/jobs/queue";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

function extractStaticAssetPath(html: string, pattern: RegExp): string {
  const match = html.match(pattern);
  if (!match?.[1]) {
    throw new Error(`Expected static asset matching ${pattern.toString()} in Bull Board HTML`);
  }
  const raw = match[1];
  if (raw.startsWith("/")) return raw;
  return `/api/monitor/queues/${raw.replace(/^\.?\//, "")}`;
}

describe("Spec 07-04 — Super Admin-only @bull-board/hono dashboard & scoped CSP", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true, agent: { adapter: fakeText() } });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("enforces 401 unauthenticated/revoked, 403 non-Super-Admin (before Idempotency), 200 Super Admin (root, trailing slash, static assets, live registry), mutation audit logging, and tightened scoped CSP", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    // Create a Role holding ALL Scheduled Job Permissions (NOT Super Admin)
    const jobAdminRoleRes = await admin.json("/api/roles", "POST", {
      name: "定时任务管理员",
      code: "job_ops_admin",
      dataScope: DATA_SCOPES.ALL,
      status: "active",
      permissionCodes: [
        PERMISSIONS.MONITOR_JOB_LIST,
        PERMISSIONS.MONITOR_JOB_CREATE,
        PERMISSIONS.MONITOR_JOB_UPDATE,
        PERMISSIONS.MONITOR_JOB_DELETE,
        PERMISSIONS.MONITOR_JOB_RUN,
        PERMISSIONS.MONITOR_JOB_LOG_LIST,
      ],
      customDeptIds: [],
    });
    expect(jobAdminRoleRes.status).toBe(201);
    const jobAdminRole = (await jobAdminRoleRes.json()) as { id: number };

    const createUserRes = await admin.json("/api/users", "POST", {
      username: "job_operator",
      name: "任务运维员",
      email: "job_operator@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [jobAdminRole.id],
    });
    expect(createUserRes.status).toBe(201);
    const jobOperator = await harness.signIn("job_operator", "Password123!");

    // 1. Super Admin -> 200 HTML dashboard on BOTH `/api/monitor/queues` and trailing-slash `/api/monitor/queues/`
    const uiRes = await admin.request("/api/monitor/queues");
    expect(uiRes.status).toBe(200);
    const uiHtml = await uiRes.text();
    expect(uiHtml.toLowerCase()).toContain("<!doctype html");

    const trailingSlashRes = await admin.request("/api/monitor/queues/");
    expect(trailingSlashRes.status).toBe(200);
    const trailingSlashHtml = await trailingSlashRes.text();
    expect(trailingSlashHtml.toLowerCase()).toContain("<!doctype html");

    // Verify guard chain executes ONCE per request (not twice): RateLimit-Remaining decrements by 1
    // and upstream headers (X-Request-Id, CSP) are preserved on trailing-slash responses too.
    const firstRemaining = Number(uiRes.headers.get("ratelimit-remaining"));
    const secondRemaining = Number(trailingSlashRes.headers.get("ratelimit-remaining"));
    expect(Number.isFinite(firstRemaining)).toBe(true);
    expect(firstRemaining - secondRemaining).toBe(1);
    expect(trailingSlashRes.headers.get("x-request-id")).toBeTruthy();
    expect(trailingSlashRes.headers.get("content-security-policy") ?? "").toContain(
      "script-src 'self'",
    );

    // Extract actual static JS & CSS asset paths served by `@bull-board/hono`
    const cssAssetPath = extractStaticAssetPath(uiHtml, /href="([^"]*static\/css\/[^"]+\.css)"/i);
    const jsAssetPath = extractStaticAssetPath(uiHtml, /src="([^"]*static\/js\/[^"]+\.js)"/i);

    const adminCssRes = await admin.request(cssAssetPath);
    expect(adminCssRes.status).toBe(200);
    expect(adminCssRes.headers.get("content-type") ?? "").toContain("text/css");

    const adminJsRes = await admin.request(jsAssetPath);
    expect(adminJsRes.status).toBe(200);
    expect(adminJsRes.headers.get("content-type") ?? "").toMatch(/javascript/i);

    // 2. Unauthenticated & invalid/revoked Session -> 401 across root, trailing slash, API & static assets
    expect((await harness.app.request("/api/monitor/queues")).status).toBe(401);
    expect((await harness.app.request("/api/monitor/queues/")).status).toBe(401);
    expect((await harness.app.request("/api/monitor/queues/api/queues")).status).toBe(401);
    expect((await harness.app.request(jsAssetPath)).status).toBe(401);

    const revokedSessionRes = await harness.app.request("/api/monitor/queues", {
      headers: { cookie: "sid=revoked_invalid_session" },
    });
    expect(revokedSessionRes.status).toBe(401);
    const revokedAssetRes = await harness.app.request(cssAssetPath, {
      headers: { cookie: "sid=revoked_invalid_session" },
    });
    expect(revokedAssetRes.status).toBe(401);

    // 3. Authenticated non-Super-Admin (holding every monitor:job:* permission) -> 403 across all paths
    expect((await jobOperator.request("/api/monitor/queues")).status).toBe(403);
    expect((await jobOperator.request("/api/monitor/queues/")).status).toBe(403);
    expect((await jobOperator.request("/api/monitor/queues/api/queues")).status).toBe(403);
    expect((await jobOperator.request(cssAssetPath)).status).toBe(403);
    expect((await jobOperator.request(jsAssetPath)).status).toBe(403);

    // Non-Super-Admin mutation with Idempotency-Key must be rejected BEFORE idempotencyMiddleware allocates Redis locks
    const forbiddenIdemKey = "bull-board-forbidden-check-001";
    const forbiddenMutateRes = await jobOperator.request(
      `/api/monitor/queues/api/queues/${QUEUE_NAMES.SCHEDULED_JOBS}/pause`,
      {
        method: "PUT",
        headers: { "Idempotency-Key": forbiddenIdemKey },
      },
    );
    expect(forbiddenMutateRes.status).toBe(403);
    const leakedIdemKeys = await harness.redis.keys(`${REDIS_KEY_PREFIXES.idempotency}*`);
    expect(leakedIdemKeys).toHaveLength(0);

    // 4. Super Admin queues API lists `scheduled-jobs` and live-attaches Spec 08 `export-jobs`
    const queuesApiRes = await admin.request("/api/monitor/queues/api/queues");
    expect(queuesApiRes.status).toBe(200);
    const queuesBody = (await queuesApiRes.json()) as {
      queues: Array<{ name: string }>;
    };
    expect(queuesBody.queues.some((q) => q.name === QUEUE_NAMES.SCHEDULED_JOBS)).toBe(true);

    expect(queuesBody.queues.some((q) => q.name === QUEUE_NAMES.AGENT_AUTOMATIONS)).toBe(true);

    createBullMQQueue(harness.redis, "export-jobs", {
      queueRegistry: harness.jobsModule.queueRegistry,
    });
    const afterRegisterRes = await admin.request("/api/monitor/queues/api/queues");
    expect(afterRegisterRes.status).toBe(200);
    const afterRegisterBody = (await afterRegisterRes.json()) as {
      queues: Array<{ name: string }>;
    };
    expect(afterRegisterBody.queues.some((q) => q.name === "export-jobs")).toBe(true);

    // 5. Audit Log: read-only GETs must NOT flood sys_audit_logs, while mutating PUT/POST writes are audited
    const beforeMutateAudits = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:queue:mutate"));
    expect(beforeMutateAudits).toHaveLength(0);

    const pauseRes = await admin.request(
      `/api/monitor/queues/api/queues/${QUEUE_NAMES.SCHEDULED_JOBS}/pause`,
      { method: "PUT" },
    );
    expect(pauseRes.status).toBeGreaterThanOrEqual(200);
    expect(pauseRes.status).toBeLessThan(300);

    const resumeRes = await admin.request(
      `/api/monitor/queues/api/queues/${QUEUE_NAMES.SCHEDULED_JOBS}/resume`,
      { method: "PUT" },
    );
    expect(resumeRes.status).toBeGreaterThanOrEqual(200);
    expect(resumeRes.status).toBeLessThan(300);

    const afterMutateAudits = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:queue:mutate"));
    expect(afterMutateAudits).toHaveLength(2);
    expect(afterMutateAudits.map((row) => row.path).sort()).toEqual([
      `/api/monitor/queues/api/queues/${QUEUE_NAMES.SCHEDULED_JOBS}/pause`,
      `/api/monitor/queues/api/queues/${QUEUE_NAMES.SCHEDULED_JOBS}/resume`,
    ]);

    // 6. Tightened scoped CSP: Bull Board disallows inline scripts while allowing inline styles; `/api/*` stays strict
    const boardCsp = uiRes.headers.get("content-security-policy") ?? "";
    expect(boardCsp).toContain("script-src 'self'");
    expect(boardCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(boardCsp).toContain("style-src 'self' 'unsafe-inline'");
    expect(boardCsp).toContain("base-uri 'self'");
    expect(boardCsp).toContain("form-action 'self'");
    expect(boardCsp).toContain("frame-ancestors 'none'");
    expect(boardCsp).toContain("object-src 'none'");

    const healthRes = await harness.app.request("/livez");
    expect(healthRes.status).toBe(200);
    const apiCsp = healthRes.headers.get("content-security-policy") ?? "";
    expect(apiCsp).toContain("default-src 'self'");
    expect(apiCsp).not.toContain("'unsafe-inline'");
  });
});
