import { schema } from "@workspace/db";
import {
  DATA_SCOPES,
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  PERMISSIONS,
  REDACTED_VALUE,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  BUILTIN_JOB_HANDLER_KEYS,
  createBuiltinJobHandlerRegistry,
  defineJobHandler,
} from "../../../src/modules/jobs/registry";
import type { JobFinalFailureEvent } from "../../../src/modules/jobs/worker";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

describe("Spec 07-02 — BullMQ Worker execution, manual trigger, retries/timeout, multi-replica dedup & Job Logs", () => {
  let harness: ApiTestHarness;
  const finalFailures: JobFinalFailureEvent[] = [];
  let replicaRunCount = 0;

  beforeAll(async () => {
    const registry = createBuiltinJobHandlerRegistry();
    registry.register(
      defineJobHandler({
        handlerKey: "test.always-fail",
        name: "测试抛错处理器",
        description: "故意抛出包含敏感凭据的错误以验证重试、脱敏堆栈与最终失败钩子",
        payloadSchema: z.object({}).strict(),
        defaultPayload: {},
        payloadHint: "{}",
        async execute() {
          throw new Error(
            'Upstream failed with password=my-raw-secret-123, {"password": "json-secret-999"}, token=abc999xyz, redis://:redis-pw-888@127.0.0.1:6379',
          );
        },
      }),
    );
    registry.register(
      defineJobHandler({
        handlerKey: "test.slow-timeout",
        name: "测试超时处理器",
        description: "模拟长耗时直到超时中止",
        payloadSchema: z.object({}).strict(),
        defaultPayload: {},
        payloadHint: "{}",
        async execute(_payload, ctx) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 10_000);
            ctx.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(ctx.signal.reason ?? new Error("Aborted"));
              },
              { once: true },
            );
          });
        },
      }),
    );
    registry.register(
      defineJobHandler({
        handlerKey: "test.count-once",
        name: "测试多副本单次执行处理器",
        description: "累计执行次数以验证多 Worker 副本不会重复消费同一作业",
        payloadSchema: z.object({}).strict(),
        defaultPayload: {},
        payloadHint: "{}",
        async execute() {
          replicaRunCount += 1;
          return { summary: `run#${replicaRunCount}` };
        },
      }),
    );

    harness = await createApiTestHarness({
      seed: true,
      jobHandlerRegistry: registry,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("consumes manual & scheduled runs across workers, logs durations/stacks, enforces RBAC & Audit Log, and drains cleanly", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    // Create a viewer with only monitor:job-log:list (cannot run jobs) and an unprivileged User
    const logViewerRoleRes = await admin.json("/api/roles", "POST", {
      name: "任务日志巡检员",
      code: "job_log_viewer",
      dataScope: DATA_SCOPES.SELF,
      status: "active",
      permissionCodes: [PERMISSIONS.MONITOR_JOB_LOG_LIST],
      customDeptIds: [],
    });
    expect(logViewerRoleRes.status).toBe(201);
    const logViewerRole = (await logViewerRoleRes.json()) as { id: number };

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

    await createUser("joblog_viewer", [logViewerRole.id]);
    await createUser("joblog_none", []);

    const logViewer = await harness.signIn("joblog_viewer", "Password123!");
    const noPerm = await harness.signIn("joblog_none", "Password123!");

    // Start TWO real BullMQ Worker replicas through the JobsModule seam against the same Redis queue
    const workerA = harness.jobsModule.startWorker({
      onFinalFailure: (event) => {
        finalFailures.push(event);
      },
    });
    const workerB = harness.jobsModule.startWorker({
      onFinalFailure: (event) => {
        finalFailures.push(event);
      },
    });

    await Promise.all([workerA.waitUntilReady(), workerB.waitUntilReady()]);

    try {
      // 1. Create a succeeding Scheduled Job (paused so only manual run triggers it)
      const okJobRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "健康巡检手动测试",
        jobGroup: "ops",
        handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK,
        cronExpression: "0 2 * * *",
        payload: { includeDatabase: true, includeRedis: true },
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 1,
        timeoutMs: 10_000,
      });
      expect(okJobRes.status).toBe(201);
      const okJob = (await okJobRes.json()) as { id: number };

      // Permission guards on manual run & log endpoints
      expect((await noPerm.request("/api/monitor/job-logs")).status).toBe(403);
      expect((await logViewer.json(`/api/monitor/jobs/${okJob.id}/run`, "POST")).status).toBe(403);

      // Trigger manual run once
      const runOkRes = await admin.json(`/api/monitor/jobs/${okJob.id}/run`, "POST");
      expect(runOkRes.status).toBe(202);
      const runOkBody = (await runOkRes.json()) as {
        queued: boolean;
        jobId: number;
        triggerType: string;
        bullJobId: string;
      };
      expect(runOkBody.queued).toBe(true);
      expect(runOkBody.jobId).toBe(okJob.id);
      expect(runOkBody.triggerType).toBe(JOB_TRIGGER_TYPES.MANUAL);

      await waitForCondition(async () => {
        const res = await logViewer.request(`/api/monitor/job-logs?jobId=${okJob.id}`);
        const data = (await res.json()) as {
          items: Array<{
            id: number;
            status: string;
            durationMs: number | null;
            resultSummary: string | null;
          }>;
        };
        return data.items.some((item) => item.status === JOB_LOG_STATUSES.SUCCESS);
      }, 10_000);

      const okLogsRes = await logViewer.request(
        `/api/monitor/job-logs?jobId=${okJob.id}&triggerType=${JOB_TRIGGER_TYPES.MANUAL}&status=${JOB_LOG_STATUSES.SUCCESS}`,
      );
      expect(okLogsRes.status).toBe(200);
      const okLogsBody = (await okLogsRes.json()) as {
        items: Array<{
          id: number;
          jobId: number;
          jobName: string | null;
          handlerKey: string;
          triggerType: string;
          status: string;
          durationMs: number | null;
          resultSummary: string | null;
        }>;
        total: number;
      };
      expect(okLogsBody.total).toBe(1);
      const okLog = okLogsBody.items[0]!;
      expect(okLog.jobName).toBe("健康巡检手动测试");
      expect(okLog.durationMs).toBeGreaterThanOrEqual(0);
      expect(okLog.resultSummary).toContain("PostgreSQL=ok");
      expect(okLog.resultSummary).toContain("Redis=ok");

      // 2. Failing handler with retryAttempts = 2 -> retries, redacts secrets in errorStack, fires onFinalFailure once
      const failJobRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "必败重试任务",
        jobGroup: "ops",
        handlerKey: "test.always-fail",
        cronExpression: "0 3 * * *",
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 2,
        timeoutMs: 5_000,
      });
      expect(failJobRes.status).toBe(201);
      const failJob = (await failJobRes.json()) as { id: number };

      expect((await admin.json(`/api/monitor/jobs/${failJob.id}/run`, "POST")).status).toBe(202);

      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, failJob.id));
        return (
          rows.filter((row) => row.status === JOB_LOG_STATUSES.FAILED).length >= 2 &&
          finalFailures.some((event) => event.jobId === failJob.id)
        );
      }, 15_000);

      const failLogsRes = await logViewer.request(`/api/monitor/job-logs?jobId=${failJob.id}`);
      const failLogsBody = (await failLogsRes.json()) as {
        items: Array<{ id: number; status: string }>;
        total: number;
      };
      expect(failLogsBody.total).toBe(2);

      const failDetailRes = await logViewer.request(
        `/api/monitor/job-logs/${failLogsBody.items[0]!.id}`,
      );
      expect(failDetailRes.status).toBe(200);
      const failDetail = (await failDetailRes.json()) as {
        status: string;
        errorStack: string | null;
        resultSummary: string | null;
      };
      expect(failDetail.status).toBe(JOB_LOG_STATUSES.FAILED);
      expect(failDetail.errorStack).toBeTruthy();
      expect(failDetail.errorStack).not.toContain("my-raw-secret-123");
      expect(failDetail.errorStack).not.toContain("json-secret-999");
      expect(failDetail.errorStack).not.toContain("abc999xyz");
      expect(failDetail.errorStack).not.toContain("redis-pw-888");
      expect(failDetail.errorStack).toContain(REDACTED_VALUE);

      // Pagination, handlerKey, date range, keyword ILIKE escaping, and detail 403/404 checks
      const page1Res = await logViewer.request(
        `/api/monitor/job-logs?jobId=${failJob.id}&page=1&pageSize=1`,
      );
      const page2Res = await logViewer.request(
        `/api/monitor/job-logs?jobId=${failJob.id}&page=2&pageSize=1`,
      );
      const page1 = (await page1Res.json()) as { items: Array<{ id: number }>; total: number };
      const page2 = (await page2Res.json()) as { items: Array<{ id: number }>; total: number };
      expect(page1.total).toBe(2);
      expect(page1.items).toHaveLength(1);
      expect(page2.items).toHaveLength(1);
      expect(page1.items[0]!.id).toBeGreaterThan(page2.items[0]!.id);

      const byHandlerRes = await logViewer.request(
        `/api/monitor/job-logs?handlerKey=${encodeURIComponent("test.always-fail")}&startedFrom=${encodeURIComponent(new Date(Date.now() - 60_000).toISOString())}&startedTo=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`,
      );
      expect(byHandlerRes.status).toBe(200);
      expect(((await byHandlerRes.json()) as { total: number }).total).toBe(2);

      const escapedLikeRes = await logViewer.request(
        `/api/monitor/job-logs?keyword=${encodeURIComponent("%")}`,
      );
      expect(escapedLikeRes.status).toBe(200);
      expect(((await escapedLikeRes.json()) as { total: number }).total).toBe(0);

      expect(
        (await noPerm.request(`/api/monitor/job-logs/${failLogsBody.items[0]!.id}`)).status,
      ).toBe(403);
      expect((await logViewer.request("/api/monitor/job-logs/999999")).status).toBe(404);

      // A single alert links to the final attempt, not an earlier failed retry.
      expect(finalFailures.filter((event) => event.jobId === failJob.id)).toEqual([
        expect.objectContaining({ logId: failLogsBody.items[0]!.id }),
      ]);

      // 3. Timeout enforcement aborts slow handler cleanly
      const timeoutJobRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "超时中止任务",
        jobGroup: "ops",
        handlerKey: "test.slow-timeout",
        cronExpression: "0 4 * * *",
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 1,
        timeoutMs: 1_000,
      });
      expect(timeoutJobRes.status).toBe(201);
      const timeoutJob = (await timeoutJobRes.json()) as { id: number };

      expect((await admin.json(`/api/monitor/jobs/${timeoutJob.id}/run`, "POST")).status).toBe(202);

      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, timeoutJob.id));
        return rows.some((row) => row.status === JOB_LOG_STATUSES.FAILED);
      }, 10_000);

      const timeoutLogs = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, timeoutJob.id));
      expect(timeoutLogs[0]?.resultSummary).toMatch(/超时|timed out/i);

      // 4. Multi-replica single execution (non-tautological): register a 1-shot BullMQ Job Scheduler (`limit: 1`)
      // with TWO active Workers and verify BOTH replicaRunCount === 1 AND sys_job_logs count === 1
      replicaRunCount = 0;
      const dedupJobRes = await admin.json("/api/monitor/jobs", "POST", {
        name: "双副本定时防重测试",
        jobGroup: "ops",
        handlerKey: "test.count-once",
        cronExpression: "0 5 * * *",
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 1,
      });
      expect(dedupJobRes.status).toBe(201);
      const dedupJob = (await dedupJobRes.json()) as { id: number };

      const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
      await harness.db
        .update(schema.sysJobs)
        .set({ status: SCHEDULED_JOB_STATUSES.ENABLED })
        .where(eq(schema.sysJobs.id, dedupJob.id));
      await queue.upsertJobScheduler(
        `test-dedup-oneshot:${dedupJob.id}`,
        { every: 100, limit: 1 },
        {
          name: "test.count-once",
          data: {
            jobId: dedupJob.id,
            jobName: "双副本定时防重测试",
            handlerKey: "test.count-once",
            payload: {},
            triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
            timeoutMs: 5_000,
          },
          opts: { attempts: 1 },
        },
      );

      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, dedupJob.id));
        return rows.some(
          (row) =>
            row.triggerType === JOB_TRIGGER_TYPES.SCHEDULED &&
            row.status === JOB_LOG_STATUSES.SUCCESS,
        );
      }, 10_000);
      await new Promise((resolve) => setTimeout(resolve, 400));

      const scheduledLogs = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, dedupJob.id));
      expect(scheduledLogs).toHaveLength(1);
      expect(scheduledLogs[0]?.triggerType).toBe(JOB_TRIGGER_TYPES.SCHEDULED);
      expect(replicaRunCount).toBe(1);

      expect(
        (
          await admin.json(`/api/monitor/jobs/${dedupJob.id}/status`, "PATCH", {
            status: SCHEDULED_JOB_STATUSES.PAUSED,
          })
        ).status,
      ).toBe(200);
      const oldTick = await queue.add("test.count-once", {
        jobId: dedupJob.id,
        jobName: "Paused Scheduled Job",
        handlerKey: "test.count-once",
        payload: {},
        triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
        timeoutMs: 5000,
      });
      await waitForCondition(async () => (await oldTick.getState()) === "completed", 5000);
      expect(replicaRunCount).toBe(1);

      // 4b. Unregistered handlerKey enqueued directly fails immediately without retries (UnrecoverableError)
      await queue.add(
        "unregistered.shell",
        {
          jobId: dedupJob.id,
          jobName: "非法直推作业",
          handlerKey: "unregistered.shell",
          payload: {},
          triggerType: JOB_TRIGGER_TYPES.MANUAL,
          timeoutMs: 5_000,
        },
        { attempts: 3, backoff: { type: "fixed", delay: 100 } },
      );

      await waitForCondition(async () => {
        const rows = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.handlerKey, "unregistered.shell"));
        return rows.some((row) => row.status === JOB_LOG_STATUSES.FAILED);
      }, 10_000);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const unregisteredLogs = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.handlerKey, "unregistered.shell"));
      expect(unregisteredLogs).toHaveLength(1);
      expect(unregisteredLogs[0]?.resultSummary).toContain("未注册的白名单处理器");

      // 5. Verify Audit Log recorded manual trigger
      const runAudits = await harness.db
        .select()
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, "monitor:job:run"))
        .orderBy(desc(schema.sysAuditLogs.id))
        .limit(5);
      expect(runAudits.length).toBeGreaterThanOrEqual(1);
      expect(runAudits[0]?.statusCode).toBe(202);
    } finally {
      // 6. Clean idempotent close() drains both workers
      await Promise.all([workerA.close(), workerB.close()]);
      await workerA.close();
    }
  });
});
