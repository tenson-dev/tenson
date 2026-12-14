import { setTimeout as delay } from "node:timers/promises";

import { schema } from "@workspace/db";
import { JOB_LOG_STATUSES, JOB_TRIGGER_TYPES, SCHEDULED_JOB_STATUSES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createJobHandlerRegistry } from "../../../src/modules/jobs/registry";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

describe("Scheduled Job reliability (distributed lock, stale log recovery, scheduler reconciliation)", () => {
  let harness: ApiTestHarness;

  afterEach(async () => {
    await harness?.dispose();
  });

  it("prevents overlapping concurrent executions of the same Scheduled Job via Redis distributed lock", async () => {
    let activeCount = 0;
    let maxConcurrent = 0;
    let executionCount = 0;
    const gate = Promise.withResolvers<void>();
    const firstEntered = Promise.withResolvers<void>();

    const registry = createJobHandlerRegistry([
      {
        handlerKey: "slow-exclusive-job",
        name: "慢独占任务",
        description: "用于验证分布式防重入锁",
        payloadHint: "",
        payloadSchema: z.object({}),
        defaultPayload: null,
        async execute() {
          executionCount += 1;
          activeCount += 1;
          maxConcurrent = Math.max(maxConcurrent, activeCount);
          firstEntered.resolve();
          try {
            await gate.promise;
            return { summary: `executed-${executionCount}` };
          } finally {
            activeCount -= 1;
          }
        },
      },
    ]);

    harness = await createApiTestHarness({ seed: true, jobHandlerRegistry: registry });
    const admin = await harness.signIn("admin", "Admin123!");

    const createRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "exclusive-lock-test",
      jobGroup: "ops",
      handlerKey: "slow-exclusive-job",
      cronExpression: "0 0 1 1 *",
      status: SCHEDULED_JOB_STATUSES.PAUSED,
    });
    expect(createRes.status).toBe(201);
    const { id: jobId } = (await createRes.json()) as { id: number };

    const worker = harness.jobsModule.startWorker({ concurrency: 4 });
    try {
      await worker.waitUntilReady();

      // Trigger first run and wait until it holds the distributed lock.
      expect((await admin.json(`/api/monitor/jobs/${jobId}/run`, "POST")).status).toBe(202);
      await firstEntered.promise;

      // Rapid second manual trigger while the first execution is still running must be skipped cleanly.
      expect((await admin.json(`/api/monitor/jobs/${jobId}/run`, "POST")).status).toBe(202);
      await delay(300);
      expect(maxConcurrent).toBe(1);
      expect(executionCount).toBe(1);

      // Release the first run and confirm exactly 1 successful Job Log exists (no overlap, no false failure).
      gate.resolve();
      await waitForCondition(async () => {
        const logs = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, jobId));
        return logs.length === 1 && logs[0]?.status === JOB_LOG_STATUSES.SUCCESS;
      }, 10_000);

      expect(maxConcurrent).toBe(1);
      expect(executionCount).toBe(1);

      // Once lock is released, a subsequent run executes normally.
      expect((await admin.json(`/api/monitor/jobs/${jobId}/run`, "POST")).status).toBe(202);
      await waitForCondition(async () => executionCount === 2, 10_000);
    } finally {
      gate.resolve();
      await worker.close();
    }
  });

  it("recovers stale running Job Logs from crashed workers and heals drifted BullMQ schedulers periodically", async () => {
    harness = await createApiTestHarness({ seed: true });
    const admin = await harness.signIn("admin", "Admin123!");

    const createRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "stale-recovery-and-drift-test",
      jobGroup: "ops",
      handlerKey: "system.health-check",
      cronExpression: "0 0 1 1 *",
      payload: { includeDatabase: true, includeRedis: true },
      status: SCHEDULED_JOB_STATUSES.ENABLED,
      timeoutMs: 2_000,
    });
    expect(createRes.status).toBe(201);
    const { id: jobId } = (await createRes.json()) as { id: number };

    // Insert 1 stale running log (older than timeout + grace) and 1 fresh running log.
    const staleStartedAt = new Date(Date.now() - 5 * 60 * 1000);
    const freshStartedAt = new Date();
    const [staleLog, freshLog] = await harness.db
      .insert(schema.sysJobLogs)
      .values([
        {
          jobId,
          handlerKey: "system.health-check",
          triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
          status: JOB_LOG_STATUSES.RUNNING,
          startedAt: staleStartedAt,
        },
        {
          jobId,
          handlerKey: "system.health-check",
          triggerType: JOB_TRIGGER_TYPES.MANUAL,
          status: JOB_LOG_STATUSES.RUNNING,
          startedAt: freshStartedAt,
        },
      ])
      .returning({ id: schema.sysJobLogs.id });

    // Simulate transient Redis drift by deleting the BullMQ scheduler entry directly.
    await harness.jobsModule.scheduledJobsQueue.removeJob(jobId);
    const beforeReconcile = await harness.jobsModule.scheduledJobsQueue.listManagedSchedulers();
    expect(beforeReconcile.some((entry) => entry.jobId === jobId)).toBe(false);

    // Start worker with fast reconciliation loop; it should both heal the drifted scheduler and recover the stale log.
    const worker = harness.jobsModule.startWorker({
      reconcileIntervalMs: 100,
      staleGraceMs: 1_000,
    });
    try {
      await worker.waitUntilReady();

      await waitForCondition(async () => {
        const [staleRow] = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.id, staleLog!.id));
        const schedulers = await harness.jobsModule.scheduledJobsQueue.listManagedSchedulers();
        return (
          staleRow?.status === JOB_LOG_STATUSES.FAILED &&
          schedulers.some((entry) => entry.jobId === jobId)
        );
      }, 10_000);

      const [recovered] = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.id, staleLog!.id));
      expect(recovered).toMatchObject({
        status: JOB_LOG_STATUSES.FAILED,
      });
      expect(recovered?.finishedAt).not.toBeNull();
      expect(recovered?.durationMs).toBeGreaterThan(0);
      expect(recovered?.resultSummary).toBeTruthy();

      const [stillFresh] = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.id, freshLog!.id));
      expect(stillFresh?.status).toBe(JOB_LOG_STATUSES.RUNNING);
    } finally {
      await worker.close();
    }
  });

  it("keeps a long-running untimed Scheduled Job log in running state while its worker holds an active Redis lease", async () => {
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();

    const registry = createJobHandlerRegistry([
      {
        handlerKey: "untimed-long-job",
        name: "无超时长任务",
        description: "用于验证活跃租约不被僵死回收误判",
        payloadHint: "",
        payloadSchema: z.object({}),
        defaultPayload: null,
        async execute() {
          started.resolve();
          await gate.promise;
          return { summary: "done" };
        },
      },
    ]);

    harness = await createApiTestHarness({ seed: true, jobHandlerRegistry: registry });
    const admin = await harness.signIn("admin", "Admin123!");

    const createRes = await admin.json("/api/monitor/jobs", "POST", {
      name: "untimed-long-job-test",
      jobGroup: "ops",
      handlerKey: "untimed-long-job",
      cronExpression: "0 0 1 1 *",
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      timeoutMs: null,
    });
    expect(createRes.status).toBe(201);
    const { id: jobId } = (await createRes.json()) as { id: number };

    const worker = harness.jobsModule.startWorker({ concurrency: 1, lockTtlMs: 5_000 });
    try {
      await worker.waitUntilReady();
      const triggerRes = await admin.request(`/api/monitor/jobs/${jobId}/run`, { method: "POST" });
      expect(triggerRes.status).toBe(202);
      await started.promise;

      // Advance stale-recovery check 8 minutes into the future (> 300s default + grace).
      // Because the worker still holds an active Redis lease, the running log must NOT be failed.
      const futureCheck = await harness.jobsModule.service.recoverStaleJobLogs({
        now: new Date(Date.now() + 8 * 60 * 1_000),
        staleGraceMs: 60_000,
      });
      expect(futureCheck.recoveredCount).toBe(0);

      const logsWhileRunning = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, jobId));
      expect(logsWhileRunning).toHaveLength(1);
      expect(logsWhileRunning[0]?.status).toBe(JOB_LOG_STATUSES.RUNNING);

      gate.resolve();
      await waitForCondition(async () => {
        const [row] = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, jobId));
        return row?.status === JOB_LOG_STATUSES.SUCCESS;
      }, 10_000);
    } finally {
      gate.resolve();
      await worker.close();
    }
  });
});
