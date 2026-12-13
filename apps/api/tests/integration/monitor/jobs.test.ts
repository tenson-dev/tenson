import { schema } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS, SCHEDULED_JOB_STATUSES } from "@workspace/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createScheduledJobsQueueHandle } from "../../../src/modules/jobs/queue";
import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import { createScheduledJobService } from "../../../src/modules/jobs/service";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

describe("Spec 07-01 — Scheduled Job CRUD, allowlist registry, BullMQ Job Scheduler sync & RBAC", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("syncs Scheduled Job CRUD/pause/resume with BullMQ Job Scheduler, enforces allowlist & RBAC, and writes Audit Logs", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    // Create a read-only viewer and an unprivileged User
    const viewerRoleRes = await admin.json("/api/roles", "POST", {
      name: "定时任务只读员",
      code: "job_viewer",
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes: [PERMISSIONS.MONITOR_JOB_LIST],
      customDeptIds: [],
    });
    expect(viewerRoleRes.status).toBe(201);
    const viewerRole = (await viewerRoleRes.json()) as { id: number };

    const createUser = async (username: string, roleIds: number[]) => {
      const res = await admin.json("/api/users", "POST", {
        username,
        name: username,
        email: `${username}@example.com`,
        password: "Password123!",
        deptId: harness.seeded!.rootDepartment.id,
        roleIds,
      });
      expect(res.status).toBe(201);
    };

    await createUser("job_viewer", [viewerRole.id]);
    await createUser("job_none", []);

    const viewer = await harness.signIn("job_viewer", "Password123!");
    const noPerm = await harness.signIn("job_none", "Password123!");

    // 1. AuthN & AuthZ enforcement
    expect((await harness.app.request("/api/monitor/jobs")).status).toBe(401);
    expect((await noPerm.request("/api/monitor/jobs")).status).toBe(403);
    expect((await noPerm.request("/api/monitor/jobs/handlers")).status).toBe(403);
    expect((await noPerm.request("/api/monitor/jobs/options")).status).toBe(403);
    expect((await viewer.request("/api/monitor/jobs/options")).status).toBe(200);
    expect(
      (
        await viewer.json("/api/monitor/jobs", "POST", {
          name: "无权创建",
          handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
          cronExpression: "*/5 * * * *",
        })
      ).status,
    ).toBe(403);

    // 2. Allowlisted handlers catalog & Cron preview
    const handlersRes = await viewer.request("/api/monitor/jobs/handlers");
    expect(handlersRes.status).toBe(200);
    const handlersBody = (await handlersRes.json()) as {
      items: Array<{ handlerKey: string; name: string }>;
    };
    const handlerKeys = handlersBody.items.map((item) => item.handlerKey);
    expect(handlerKeys).toContain(BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK);
    expect(handlerKeys).toContain(BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS);

    for (const [locale, name, payloadHint] of [
      ["zh-CN", "清理过期导出与临时文件", "进行试运行"],
      ["en-US", "Clean up expired exports and temporary files", "preview the cleanup"],
      ["ja-JP", "期限切れエクスポートと一時ファイルをクリーンアップ", "試行できます"],
    ] as const) {
      const response = await viewer.request("/api/monitor/jobs/handlers", {
        headers: { "accept-language": locale },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-language")).toBe(locale);
      const body = (await response.json()) as { items: Array<{ handlerKey: string }> };
      expect(
        body.items.find(
          (item) => item.handlerKey === BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS,
        ),
      ).toMatchObject({
        name,
        description: expect.stringContaining("sys.export.retentionDays"),
        payloadHint: expect.stringContaining(payloadHint),
        defaultPayload: { dryRun: false },
      });
    }

    const previewRes = await viewer.request(
      `/api/monitor/jobs/cron-preview?expression=${encodeURIComponent("*/15 * * * *")}&count=5`,
    );
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      valid: boolean;
      nextRuns: string[];
    };
    expect(previewBody.valid).toBe(true);
    expect(previewBody.nextRuns).toHaveLength(5);
    expect(previewBody).toMatchObject({ timezone: "UTC" });

    // 3. Reject unregistered handlerKey, invalid Cron expression, and invalid payload with 400
    const badHandlerRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "非法处理器",
      handlerKey: "os.exec",
      cronExpression: "*/5 * * * *",
    });
    expect(badHandlerRes.status).toBe(400);

    const badCronRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "非法表达式",
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
      cronExpression: "not-a-cron",
    });
    expect(badCronRes.status).toBe(400);

    const badPayloadRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "非法参数",
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS,
      cronExpression: "0 2 * * *",
      payload: { retentionDays: 9999 },
    });
    expect(badPayloadRes.status).toBe(400);

    // 4. Create enabled Scheduled Job -> synced immediately to BullMQ Job Scheduler in Redis
    const createRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "健康巡检_100%",
      jobGroup: "ops",
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
      cronExpression: "*/10 * * * *",
      payload: { includeDatabase: true, includeRedis: true },
      status: SCHEDULED_JOB_STATUSES.ENABLED,
      retryAttempts: 4,
      timeoutMs: 15_000,
      remark: "每 10 分钟巡检依赖连通性",
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      id: number;
      name: string;
      status: string;
      cronExpression: string;
      nextRunAt: string | null;
      retryAttempts: number;
      timeoutMs: number | null;
    };
    expect(created.id).toBeGreaterThan(0);
    expect(created.status).toBe(SCHEDULED_JOB_STATUSES.ENABLED);
    expect(created.nextRunAt).toBeTruthy();

    const queueHandle = harness.jobsModule.scheduledJobsQueue;
    const queue = queueHandle.getQueue();

    expect(await queueHandle.hasScheduler(created.id)).toBe(true);
    let schedulers = await queue.getJobSchedulers();
    expect(schedulers.some((entry) => entry.pattern === "*/10 * * * *")).toBe(true);

    for (const [locale, keyword] of [
      ["zh-CN", "系统健康巡检"],
      ["en-US", "SYSTEM HEALTH"],
      ["ja-JP", "ヘルスチェック"],
    ] as const) {
      const results = await viewer.request(
        "/api/monitor/jobs?keyword=" + encodeURIComponent(keyword) + "&jobGroup=ops",
        { headers: { "accept-language": locale } },
      );
      expect(await results.json()).toMatchObject({ items: [{ id: created.id }], total: 1 });
    }

    // Verify ILIKE wildcard escaping on list search
    const literalPercentRes = await viewer.request(
      `/api/monitor/jobs?keyword=${encodeURIComponent("100%")}`,
      { headers: { "accept-language": "ja-JP" } },
    );
    expect(literalPercentRes.status).toBe(200);
    const literalPercentBody = (await literalPercentRes.json()) as {
      items: Array<{ id: number }>;
      total: number;
    };
    expect(literalPercentBody.total).toBe(1);
    expect(literalPercentBody.items[0]).toMatchObject({
      id: created.id,
      name: created.name,
      handlerName: "システムヘルスチェック",
    });

    const wildcardOnlyRes = await viewer.request(
      `/api/monitor/jobs?keyword=${encodeURIComponent("%")}`,
    );
    expect(wildcardOnlyRes.status).toBe(200);
    const wildcardOnlyBody = (await wildcardOnlyRes.json()) as { total: number };
    expect(wildcardOnlyBody.total).toBe(1);

    // 5. Update Cron expression -> BullMQ Job Scheduler pattern updated immediately
    const updateRes = await admin.json(`/api/monitor/jobs/${created.id}`, "PATCH", {
      cronExpression: "0 */2 * * *",
      retryAttempts: 5,
    });
    expect(updateRes.status).toBe(200);
    schedulers = await queue.getJobSchedulers();
    expect(await queueHandle.hasScheduler(created.id)).toBe(true);
    expect(schedulers.some((entry) => entry.pattern === "0 */2 * * *")).toBe(true);

    // 6. Pause Scheduled Job -> removed from BullMQ Job Scheduler, nextRunAt becomes null
    const pauseRes = await admin.json(`/api/monitor/jobs/${created.id}/status`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
    });
    expect(pauseRes.status).toBe(200);
    const paused = (await pauseRes.json()) as { status: string; nextRunAt: string | null };
    expect(paused.status).toBe(SCHEDULED_JOB_STATUSES.PAUSED);
    expect(paused.nextRunAt).toBeNull();

    expect(await queueHandle.hasScheduler(created.id)).toBe(false);

    // 7. Resume Scheduled Job -> restored to BullMQ Job Scheduler
    const resumeRes = await admin.json(`/api/monitor/jobs/${created.id}/status`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.ENABLED,
    });
    expect(resumeRes.status).toBe(200);
    expect(await queueHandle.hasScheduler(created.id)).toBe(true);
    schedulers = await queue.getJobSchedulers();
    expect(schedulers.some((entry) => entry.pattern === "0 */2 * * *")).toBe(true);

    // 8. Startup idempotent reconciliation removes stale orphan schedulers and restores missing enabled jobs
    await queueHandle.upsertJob({
      id: 999_999,
      name: "orphan",
      jobGroup: "ops",
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
      cronExpression: "0 1 * * *",
      payload: null,
      retryAttempts: 1,
      timeoutMs: null,
    });
    await queueHandle.removeJob(created.id);

    const reconcileResult = await harness.jobsModule.reconcileSchedulers();
    expect(reconcileResult.upsertedCount).toBeGreaterThanOrEqual(1);
    expect(reconcileResult.removedCount).toBeGreaterThanOrEqual(1);
    expect(harness.jobsModule.queueRegistry.list().some((q) => q.name === "scheduled-jobs")).toBe(
      true,
    );

    expect(await queueHandle.hasScheduler(created.id)).toBe(true);
    expect(await queueHandle.hasScheduler(999_999)).toBe(false);
    expect((await harness.jobsModule.reconcileSchedulers()).upsertedCount).toBe(0);

    // 8b. Concurrent update + pause stays serialized between PG and BullMQ without leaving a paused job scheduled
    await Promise.all([
      admin.json(`/api/monitor/jobs/${created.id}`, "PATCH", { remark: "并发更新备注" }),
      admin.json(`/api/monitor/jobs/${created.id}/status`, "PATCH", {
        status: SCHEDULED_JOB_STATUSES.PAUSED,
      }),
    ]);
    const [latestRow] = await harness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.id, created.id))
      .limit(1);
    expect(await queueHandle.hasScheduler(created.id)).toBe(
      latestRow?.status === SCHEDULED_JOB_STATUSES.ENABLED,
    );

    // 9. Delete Scheduled Job -> removed from both DB and BullMQ Job Scheduler
    const deleteRes = await admin.json(`/api/monitor/jobs/${created.id}`, "DELETE");
    expect(deleteRes.status).toBe(200);

    expect(await queueHandle.hasScheduler(created.id)).toBe(false);

    // 10. Verify Audit Logs recorded all mutations with diffs
    const auditRows = await harness.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, "monitor:job:update"))
      .orderBy(desc(schema.sysAuditLogs.id))
      .limit(5);
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    expect(auditRows[0]?.payload?.before).toBeTruthy();
    expect(auditRows[0]?.payload?.after).toBeTruthy();
  });

  it("orders reconciliation and pause across independent instances and audits before Redis", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const response = await admin.json("/api/monitor/jobs", "POST", {
      name: "Replica reconciliation",
      handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
      cronExpression: "0 4 * * *",
      status: SCHEDULED_JOB_STATUSES.ENABLED,
    });
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: number };
    const queue = harness.jobsModule.scheduledJobsQueue;
    const replicaQueue = createScheduledJobsQueueHandle(harness.redis);
    const replica = createScheduledJobService({
      db: harness.db,
      registry: harness.jobsModule.jobHandlerRegistry,
      queueHandle: replicaQueue,
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const upsert = replicaQueue.upsertJob;
    const pause = vi.spyOn(replicaQueue, "upsertJob").mockImplementation(async (job) => {
      if (job.id === id) {
        entered.resolve();
        await release.promise;
      }
      return upsert(job);
    });
    const reconcile = replica.reconcileSchedulers();
    let pauseRequest: Promise<Response> | undefined;
    try {
      await Promise.race([entered.promise, reconcile]);
      pauseRequest = admin.json(`/api/monitor/jobs/${id}/status`, "PATCH", {
        status: SCHEDULED_JOB_STATUSES.PAUSED,
      });
      await waitForCondition(async () => {
        const result = await harness.db.execute<{ waiting: boolean }>(sql`
          SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
              AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
          ) AS waiting
        `);
        return result.rows[0]?.waiting === true;
      }, 5000);
      release.resolve();
      expect((await pauseRequest).status).toBe(200);
      await reconcile;
      expect(await queue.hasScheduler(id)).toBe(false);
    } finally {
      release.resolve();
      await Promise.allSettled([reconcile, pauseRequest]);
      pause.mockRestore();
      await replicaQueue.close();
    }

    expect(
      (
        await admin.json(`/api/monitor/jobs/${id}/status`, "PATCH", {
          status: SCHEDULED_JOB_STATUSES.ENABLED,
        })
      ).status,
    ).toBe(200);
    const removeJob = queue.removeJob;
    const remove = vi.spyOn(queue, "removeJob").mockImplementation(async (jobId) => {
      if (jobId === id) throw new Error("Simulated Redis outage");
      return removeJob(jobId);
    });
    const worker = harness.jobsModule.startWorker();
    try {
      await worker.waitUntilReady();
      try {
        const failed = await admin.json(`/api/monitor/jobs/${id}/status`, "PATCH", {
          status: SCHEDULED_JOB_STATUSES.PAUSED,
        });
        expect(failed.status).toBe(500);
        expect(remove).toHaveBeenCalledWith(id);
        const [audit] = await harness.db
          .select()
          .from(schema.sysAuditLogs)
          .where(
            and(
              eq(schema.sysAuditLogs.path, `/api/monitor/jobs/${id}/status`),
              eq(schema.sysAuditLogs.action, "monitor:job:status"),
            ),
          )
          .orderBy(desc(schema.sysAuditLogs.id))
          .limit(1);
        expect(audit).toMatchObject({
          statusCode: 200,
          payload: { after: { status: SCHEDULED_JOB_STATUSES.PAUSED } },
        });
      } finally {
        remove.mockRestore();
      }
      await waitForCondition(async () => !(await queue.hasScheduler(id)), 12_000);
    } finally {
      await worker.close();
    }
  });

  it("returns all Scheduled Job names, groups and IDs for filtering across pages", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const jobs = await harness.db
      .insert(schema.sysJobs)
      .values(
        Array.from({ length: 105 }, (_, i) => ({
          name: "模拟任务" + i,
          jobGroup: i < 102 ? "验收" : "归档",
          handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
          status: SCHEDULED_JOB_STATUSES.PAUSED,
          cronExpression: "0 0 * * *",
        })),
      )
      .returning({
        id: schema.sysJobs.id,
        name: schema.sysJobs.name,
        jobGroup: schema.sysJobs.jobGroup,
      });
    const response = await admin.request("/api/monitor/jobs/options");
    expect(response.status).toBe(200);
    const { items } = (await response.json()) as { items: unknown[] };
    expect(items).toEqual(expect.arrayContaining(jobs));
  });
});
