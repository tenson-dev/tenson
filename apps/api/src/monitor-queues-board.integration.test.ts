import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBullMQQueue, QUEUE_NAMES } from "./modules/jobs/queue";
import { type ApiTestHarness, createApiTestHarness } from "./test-utils/harness";

describe("Spec 07-04 — Super Admin-only @bull-board/hono dashboard & scoped CSP", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("enforces 401 unauthenticated, 403 non-Super-Admin (even with all job permissions), 200 Super Admin with live queue registry, and scoped CSP", async () => {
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

    // 1. Unauthenticated requests -> 401 on UI root and internal API subpaths
    expect((await harness.app.request("/api/monitor/queues")).status).toBe(401);
    expect((await harness.app.request("/api/monitor/queues/api/queues")).status).toBe(401);

    // 2. Authenticated non-Super-Admin (holding every monitor:job:* permission) -> 403
    expect((await jobOperator.request("/api/monitor/queues")).status).toBe(403);
    expect((await jobOperator.request("/api/monitor/queues/")).status).toBe(403);
    expect((await jobOperator.request("/api/monitor/queues/api/queues")).status).toBe(403);

    // 3. Super Admin -> 200 HTML dashboard and 200 queues API listing `scheduled-jobs`
    const uiRes = await admin.request("/api/monitor/queues");
    expect(uiRes.status).toBe(200);
    const uiHtml = await uiRes.text();
    expect(uiHtml.toLowerCase()).toContain("<!doctype html");

    const queuesApiRes = await admin.request("/api/monitor/queues/api/queues");
    expect(queuesApiRes.status).toBe(200);
    const queuesBody = (await queuesApiRes.json()) as {
      queues: Array<{ name: string }>;
    };
    expect(queuesBody.queues.some((q) => q.name === QUEUE_NAMES.SCHEDULED_JOBS)).toBe(true);

    // 4. Registering a future queue (e.g. Spec 08 Export Job) auto-surfaces in Bull Board
    createBullMQQueue(harness.redis, "export-jobs", {
      queueRegistry: harness.queueRegistry,
    });
    const afterRegisterRes = await admin.request("/api/monitor/queues/api/queues");
    expect(afterRegisterRes.status).toBe(200);
    const afterRegisterBody = (await afterRegisterRes.json()) as {
      queues: Array<{ name: string }>;
    };
    expect(afterRegisterBody.queues.some((q) => q.name === "export-jobs")).toBe(true);

    // 5. Scoped CSP: Bull Board allows inline scripts/styles, while regular `/api/*` endpoints stay strict
    const boardCsp = uiRes.headers.get("content-security-policy") ?? "";
    expect(boardCsp).toContain("'unsafe-inline'");
    expect(boardCsp).toContain("frame-ancestors 'none'");

    const healthRes = await harness.app.request("/api/health");
    expect(healthRes.status).toBe(200);
    const apiCsp = healthRes.headers.get("content-security-policy") ?? "";
    expect(apiCsp).toContain("default-src 'self'");
    expect(apiCsp).not.toContain("'unsafe-inline'");
  });
});
