import { schema, seedRbacCore } from "@tenson/db";
import {
  BUILTIN_LOG_CLEANUP_JOB,
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  type JobLogStatus,
  LOG_CLEANUP_BUILTIN_KEY,
  PERMISSIONS,
  SCHEDULED_JOB_STATUSES,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { logRetentionDaysSettings } from "@tenson/shared/settings";
import { desc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import type { JobFinalFailureEvent } from "../../../src/modules/jobs/worker";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";

const HANDLER_KEY = BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_LOGS;
const FIXTURE_ACTION = "fixture.log-retention";

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 86_400_000);
}

function auditLog(createdAt: Date, path = "/fixture/log-retention"): schema.NewAuditLogRow {
  return {
    action: FIXTURE_ACTION,
    path,
    method: "POST",
    statusCode: 200,
    durationMs: 1,
    createdAt,
  };
}

function loginLog(createdAt: Date): schema.NewLoginLogRow {
  return { username: "log-retention-fixture", status: "failure", createdAt };
}

function jobLog(jobId: number, startedAt: Date, status: JobLogStatus): schema.NewJobLogRow {
  return {
    jobId,
    startedAt,
    status,
    handlerKey: HANDLER_KEY,
    triggerType: JOB_TRIGGER_TYPES.MANUAL,
  };
}

describe("Log Retention Auto-Cleanup Scheduled Job", () => {
  let harness: ApiTestHarness;
  let admin: TestSession;
  let cleanupJob: schema.ScheduledJobRow;
  let finalFailures: JobFinalFailureEvent[];

  const findCleanupJobs = () =>
    harness.db.select().from(schema.sysJobs).where(eq(schema.sysJobs.handlerKey, HANDLER_KEY));

  beforeEach(async () => {
    harness = await createApiTestHarness({ seed: true });
    admin = await harness.signIn("admin", "Admin123!");
    const [seededJob] = await findCleanupJobs();
    expect(seededJob).toBeDefined();
    cleanupJob = seededJob!;
    finalFailures = [];
  });

  afterEach(async () => {
    await harness?.dispose();
  });

  async function updateJob(input: Record<string, unknown>) {
    const response = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      ...input,
    });
    expect(response.status).toBe(200);
  }

  async function startWorker() {
    const worker = harness.jobsModule.startWorker({
      onFinalFailure: (event) => {
        finalFailures.push(event);
      },
    });
    await worker.waitUntilReady();
  }

  async function runCleanup(locale: Locale = "zh-CN") {
    const response = await admin.json(`/api/monitor/jobs/${cleanupJob.id}/run`, "POST", undefined, {
      "accept-language": locale,
    });
    expect(response.status).toBe(202);
    const { bullJobId } = (await response.json()) as { bullJobId: string };
    const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
    await waitForCondition(async () => {
      const job = await queue.getJob(bullJobId);
      const state = await job?.getState();
      return state === "completed" || state === "failed";
    }, 15_000);

    const [log] = await harness.db
      .select()
      .from(schema.sysJobLogs)
      .where(eq(schema.sysJobLogs.jobId, cleanupJob.id))
      .orderBy(desc(schema.sysJobLogs.id))
      .limit(1);
    expect(log).toBeDefined();
    return log!;
  }

  function countFixtureAuditLogs() {
    return harness.db.$count(schema.sysAuditLogs, eq(schema.sysAuditLogs.action, FIXTURE_ACTION));
  }

  it("reconciles and executes the seeded scheduler while preserving operator settings on reseed", async () => {
    expect(await findCleanupJobs()).toEqual([cleanupJob]);
    expect(cleanupJob).toMatchObject({
      jobGroup: "system",
      handlerKey: HANDLER_KEY,
      cronExpression: "0 4 * * *",
      payload: { dryRun: false },
      status: SCHEDULED_JOB_STATUSES.ENABLED,
      retryAttempts: 3,
      timeoutMs: 300_000,
    });

    const queue = harness.jobsModule.scheduledJobsQueue;
    await harness.jobsModule.reconcileSchedulers();
    expect(await queue.hasScheduler(cleanupJob.id)).toBe(true);
    expect(await queue.getQueue().getJobSchedulers()).toEqual(
      expect.arrayContaining([expect.objectContaining({ pattern: "0 4 * * *", tz: "UTC" })]),
    );

    await updateJob({ retryAttempts: 2 });
    const edited = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
      cronExpression: "0 5 * * *",
      payload: { dryRun: true },
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({
      ...BUILTIN_LOG_CLEANUP_JOB,
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      retryAttempts: 2,
    });
    for (const identityChange of [
      { name: "改名的清理任务" },
      { jobGroup: "maintenance" },
      { handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK },
    ]) {
      const rejected = await admin.json(
        `/api/monitor/jobs/${cleanupJob.id}`,
        "PATCH",
        identityChange,
      );
      expect(rejected.status).toBe(409);
    }
    await seedRbacCore(harness.db);
    await harness.jobsModule.reconcileSchedulers();
    expect(await findCleanupJobs()).toEqual([
      expect.objectContaining({
        id: cleanupJob.id,
        ...BUILTIN_LOG_CLEANUP_JOB,
        cronExpression: "0 5 * * *",
        payload: { dryRun: true },
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 2,
      }),
    ]);
    expect(await queue.hasScheduler(cleanupJob.id)).toBe(false);

    await updateJob({ cronExpression: "* * * * * *", status: SCHEDULED_JOB_STATUSES.ENABLED });
    await startWorker();
    await waitForCondition(async () => {
      const logs = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, cleanupJob.id));
      return logs.some(
        (log) =>
          log.triggerType === JOB_TRIGGER_TYPES.SCHEDULED &&
          log.status === JOB_LOG_STATUSES.SUCCESS &&
          log.resultSummary?.startsWith("[dryRun]"),
      );
    }, 10_000);
  });

  it("identifies the built-in Scheduled Job independently of its display name and handler reuse", async () => {
    await harness.db
      .update(schema.sysJobs)
      .set({ name: "Localized built-in cleanup" })
      .where(eq(schema.sysJobs.id, cleanupJob.id));
    const protectedJob = await admin.json(
      `/api/monitor/jobs/${cleanupJob.id}`,
      "PATCH",
      { handlerKey: BUILTIN_JOB_HANDLER_KEYS.SYSTEM_HEALTH_CHECK },
      { "accept-language": "en-US" },
    );
    expect(protectedJob.status).toBe(409);
    expect(await protectedJob.json()).toMatchObject({
      messageKey: "errors.builtinLogJobIdentityLocked",
    });

    const customJob = await admin.json("/api/monitor/jobs", "POST", {
      name: "Custom cleanup",
      cronExpression: "0 6 * * *",
      jobGroup: BUILTIN_LOG_CLEANUP_JOB.jobGroup,
      handlerKey: HANDLER_KEY,
      status: SCHEDULED_JOB_STATUSES.PAUSED,
    });
    expect(customJob.status).toBe(201);
    const { id } = (await customJob.json()) as { id: number };
    const updated = await admin.json(`/api/monitor/jobs/${id}`, "PATCH", {
      name: "Renamed cleanup",
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ name: "Renamed cleanup", builtinKey: null });

    await seedRbacCore(harness.db);
    const jobs = await findCleanupJobs();
    expect(jobs).toHaveLength(2);
    expect(jobs.find((job) => job.builtinKey === LOG_CLEANUP_BUILTIN_KEY)?.id).toBe(cleanupJob.id);
  });

  it("writes Job Log summaries in the Locale of the manual run", async () => {
    await updateJob({ payload: { dryRun: true } });
    await startWorker();
    const preview = await runCleanup("ja-JP");
    expect(preview.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(preview.resultSummary).toContain("ログのクリーンアップが完了しました");
    expect(preview.resultSummary).toContain("監査ログ：保持期間 180 日");
  });

  it("previews eligible rows, then removes only expired logs and protects nonterminal Job Logs", async () => {
    const { db } = harness;
    const [, recentAudit] = await db
      .insert(schema.sysAuditLogs)
      .values([auditLog(daysAgo(181)), auditLog(daysAgo(179))])
      .returning({ id: schema.sysAuditLogs.id });
    const [, recentLogin] = await db
      .insert(schema.sysLoginLogs)
      .values([loginLog(daysAgo(91)), loginLog(daysAgo(89))])
      .returning({ id: schema.sysLoginLogs.id });
    const fixtures = await db
      .insert(schema.sysJobLogs)
      .values([
        jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.SUCCESS),
        jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.FAILED),
        jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.PENDING),
        jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.RUNNING),
        jobLog(cleanupJob.id, daysAgo(29), JOB_LOG_STATUSES.SUCCESS),
      ])
      .returning({ id: schema.sysJobLogs.id });
    const initialAuditCount = await db.$count(schema.sysAuditLogs);
    const initialLoginCount = await db.$count(schema.sysLoginLogs);

    await updateJob({ payload: { dryRun: true } });
    await startWorker();
    const preview = await runCleanup();
    expect(preview.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(preview.resultSummary).toContain("[dryRun]");
    expect(preview.resultSummary).toContain(
      "操作审计日志：保留期 180 天（来源=default），扫描 1 条，删除 0 条",
    );
    expect(preview.resultSummary).toContain(
      "登录日志：保留期 90 天（来源=default），扫描 1 条，删除 0 条",
    );
    expect(preview.resultSummary).toContain(
      "任务日志：保留期 30 天（来源=default），扫描 2 条，删除 0 条",
    );
    expect(await countFixtureAuditLogs()).toBe(2);
    expect(await db.$count(schema.sysAuditLogs)).toBe(initialAuditCount + 2);
    expect(await db.$count(schema.sysLoginLogs)).toBe(initialLoginCount);
    expect(await db.$count(schema.sysJobLogs)).toBe(fixtures.length + 1);

    await updateJob({ payload: { dryRun: false } });
    const completed = await runCleanup();
    expect(completed.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(completed.resultSummary).toContain(
      "操作审计日志：保留期 180 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(completed.resultSummary).toContain(
      "登录日志：保留期 90 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(completed.resultSummary).toContain(
      "任务日志：保留期 30 天（来源=default），扫描 2 条，删除 2 条",
    );

    expect(
      await db
        .select({ id: schema.sysAuditLogs.id })
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, FIXTURE_ACTION)),
    ).toEqual([recentAudit]);
    expect(
      await db
        .select({ id: schema.sysLoginLogs.id })
        .from(schema.sysLoginLogs)
        .where(eq(schema.sysLoginLogs.username, "log-retention-fixture")),
    ).toEqual([recentLogin]);
    const retainedJobs = await db
      .select({ id: schema.sysJobLogs.id })
      .from(schema.sysJobLogs)
      .orderBy(schema.sysJobLogs.id);
    expect(retainedJobs.map(({ id }) => id)).toEqual([
      ...fixtures.slice(2).map(({ id }) => id),
      preview.id,
      completed.id,
    ]);

    const logDetails = await admin.request(`/api/monitor/job-logs/${completed.id}`);
    expect(logDetails.status).toBe(200);
    expect(await logDetails.json()).toMatchObject({ resultSummary: completed.resultSummary });
    expect(await db.$count(schema.sysAuditLogs)).toBe(initialAuditCount - 1 + 4);
    expect(
      await db.$count(
        schema.sysAuditLogs,
        eq(schema.sysAuditLogs.action, PERMISSIONS.MONITOR_JOB_RUN),
      ),
    ).toBe(2);
  });

  it("rejects invalid Notification and Notification Delivery retention periods", async () => {
    for (const key of [
      "sys.notification.retentionDays",
      "sys.notification.deliveryRetentionDays",
    ]) {
      for (const days of [-1, 0.5, 3_651]) {
        const response = await admin.json("/api/settings/retention", "PATCH", { [key]: days });
        expect(response.status).toBe(400);
      }
    }
  });

  it("previews and removes expired personal Notifications in batches without archiving or touching Notices", async () => {
    const { db } = harness;
    const userId = harness.seeded!.superAdminUserId;
    const [notice] = await db
      .insert(schema.sysNotices)
      .values({
        title: "News",
        status: "published",
        publicationNumber: 1,
        createdAt: daysAgo(120),
        publishedAt: daysAgo(120),
      })
      .returning();
    await db.insert(schema.sysNoticeReads).values({
      noticeId: notice!.id,
      publicationNumber: 1,
      userId,
      readAt: daysAgo(119),
    });
    const notification = {
      userId,
      topicKey: "task.export",
      eventType: "export.completed",
      severity: "info",
      title: "Export ready",
      body: "Private report",
    } as const;
    await db.insert(schema.sysNotifications).values([
      ...Array.from({ length: 101 }, (_, i) => ({
        ...notification,
        id: "old-" + i,
        createdAt: daysAgo(91),
        readAt: i === 0 ? daysAgo(1) : null,
      })),
      { ...notification, id: "recent", createdAt: daysAgo(89) },
    ]);

    // 未配置归档存储时，通知清理仍应独立完成。
    const payload = {
      coldArchive: true,
      auditRetentionDays: 0,
      loginRetentionDays: 0,
      batchSize: 100,
    };
    await updateJob({ payload: { ...payload, dryRun: true } });
    await startWorker();
    const preview = await runCleanup();
    expect(preview.resultSummary).toContain(
      "个人通知：保留期 90 天（来源=default），扫描 101 条，删除 0 条",
    );
    expect(await db.$count(schema.sysNotifications)).toBe(102);

    await updateJob({ payload });
    const completed = await runCleanup();
    expect(completed.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(completed.resultSummary).toContain(
      "个人通知：保留期 90 天（来源=default），扫描 101 条，删除 101 条",
    );
    expect(await (await admin.request("/api/notifications")).json()).toMatchObject({
      total: 1,
      unreadCount: 1,
      items: [{ id: "recent" }],
    });
    expect(await (await admin.request("/api/notices/inbox")).json()).toMatchObject({
      total: 1,
      unreadCount: 0,
      items: [{ id: notice!.id, isRead: true }],
    });
  });

  it("keeps Notification Deliveries indefinitely at zero and purges only expired terminal records up to the per-table limit", async () => {
    const { db } = harness;
    const { sysNotifications: inbox, sysNotificationDeliveries: deliveries } = schema;
    const userId = harness.seeded!.superAdminUserId;
    const event = { topicKey: "task.export", eventType: "export.completed" };
    await db.insert(inbox).values({
      ...event,
      id: "retained",
      userId,
      severity: "info",
      title: "Export ready",
      body: "Private report",
      createdAt: daysAgo(120),
    });
    const old = {
      ...event,
      notificationId: "retained",
      recipientUserId: userId,
      channel: "email",
      createdAt: daysAgo(31),
    };
    const terminal = [
      "delivered",
      "dead_letter",
      "cancelled",
      "skipped_preference",
      "skipped_quiet_hours",
      "skipped_degraded",
      "skipped_no_destination",
    ] as const;
    const active = ["deferred", "delivering", "failed", "pending"] as const;
    await db.insert(deliveries).values([
      ...Array.from({ length: 1_001 }, (_, i) => ({
        ...old,
        id: "old-" + i,
        status: terminal[i % terminal.length]!,
      })),
      ...active.map((status) => ({ ...old, id: status, status })),
      { ...old, id: "recent", status: "dead_letter", createdAt: daysAgo(6) },
    ]);
    const keep = await admin.json("/api/settings/retention", "PATCH", {
      "sys.notification.retentionDays": 0,
      "sys.notification.deliveryRetentionDays": 0,
    });
    expect(keep.status).toBe(200);
    await updateJob({
      payload: {
        coldArchive: true,
        auditRetentionDays: 0,
        loginRetentionDays: 0,
        batchSize: 100,
        maxDeletePerTable: 1_000,
      },
    });
    await startWorker();
    const kept = await runCleanup();
    expect(kept.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(await db.$count(deliveries)).toBe(1_006);

    const change = await admin.json("/api/settings/retention", "PATCH", {
      "sys.notification.deliveryRetentionDays": 7,
    });
    expect(change.status).toBe(200);
    const first = await runCleanup();
    expect(first.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(first.resultSummary).toContain(
      "通知投递记录：保留期 7 天（来源=config），扫描 1000 条，删除 1000 条",
    );
    expect(await db.$count(deliveries)).toBe(6);
    const second = await runCleanup();
    expect(second.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(await db.select({ id: deliveries.id }).from(deliveries).orderBy(deliveries.id)).toEqual([
      { id: "deferred" },
      { id: "delivering" },
      { id: "failed" },
      { id: "pending" },
      { id: "recent" },
    ]);
    expect(await db.$count(inbox)).toBe(1);
  });

  it("honors permanent retention, explicit payload precedence, and defaults for missing configurations", async () => {
    const { db } = harness;
    const { audit, login } = logRetentionDaysSettings;
    const saved = await admin.json("/api/settings/retention", "PATCH", { [audit.key]: 60 });
    expect(saved.status).toBe(200);
    await db.insert(schema.sysConfigs).values({
      configKey: login.key,
      name: login.name,
      configValue: "never",
      isBuiltin: true,
    });
    await db.insert(schema.sysAuditLogs).values(auditLog(daysAgo(400)));
    await db.insert(schema.sysLoginLogs).values(loginLog(daysAgo(14)));
    const [expiredJob] = await db
      .insert(schema.sysJobLogs)
      .values(jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.SUCCESS))
      .returning({ id: schema.sysJobLogs.id });

    await updateJob({ payload: { auditRetentionDays: 0, loginRetentionDays: 7 } });
    await startWorker();
    const completed = await runCleanup();
    expect(completed.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(completed.resultSummary).toContain(
      "操作审计日志：保留期 0 天（来源=payload），扫描 0 条，删除 0 条，永久保留，已跳过",
    );
    expect(completed.resultSummary).toContain(
      "登录日志：保留期 7 天（来源=payload），扫描 1 条，删除 1 条",
    );
    expect(completed.resultSummary).toContain(
      "任务日志：保留期 30 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(await countFixtureAuditLogs()).toBe(1);
    expect(
      await db.$count(
        schema.sysLoginLogs,
        eq(schema.sysLoginLogs.username, "log-retention-fixture"),
      ),
    ).toBe(0);
    expect(await db.$count(schema.sysJobLogs, eq(schema.sysJobLogs.id, expiredJob!.id))).toBe(0);
    expect(
      await db.$count(
        schema.sysAuditLogs,
        eq(schema.sysAuditLogs.action, PERMISSIONS.SYSTEM_SETTING_UPDATE),
      ),
    ).toBe(1);
  });

  it("caps a table across several batches and resumes on the next run", async () => {
    const old = auditLog(daysAgo(200));
    const { db } = harness;
    await db.insert(schema.sysAuditLogs).values(Array.from({ length: 1_205 }, () => old));
    await db.insert(schema.sysLoginLogs).values(loginLog(daysAgo(100)));
    await updateJob({ payload: { batchSize: 300, maxDeletePerTable: 1_000 } });
    await startWorker();

    const first = await runCleanup();
    expect(first.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(first.resultSummary).toContain(
      "删除 1000 条，已达到本轮单表删除上限（truncated: true）",
    );
    expect(first.resultSummary).toContain(
      "登录日志：保留期 90 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(await countFixtureAuditLogs()).toBe(205);

    const second = await runCleanup();
    expect(second.status).toBe(JOB_LOG_STATUSES.SUCCESS);
    expect(second.resultSummary).toContain(
      "操作审计日志：保留期 180 天（来源=default），扫描 205 条，删除 205 条",
    );
    expect(second.resultSummary).not.toContain("truncated: true");
    expect(await countFixtureAuditLogs()).toBe(0);
  });

  it("skips invalid live configuration and alerts after cleaning the other logs", async () => {
    const { db } = harness;
    const { key, defaultValue } = logRetentionDaysSettings.audit;
    const saved = await admin.json("/api/settings/retention", "PATCH", { [key]: defaultValue });
    expect(saved.status).toBe(200);
    expect((await admin.request(`/api/configs/by-key/${key}`)).status).toBe(200);
    await db
      .update(schema.sysConfigs)
      .set({ configValue: "30d" })
      .where(eq(schema.sysConfigs.configKey, key));
    await db.insert(schema.sysAuditLogs).values(auditLog(daysAgo(400)));
    await db.insert(schema.sysLoginLogs).values(loginLog(daysAgo(120)));
    const [expiredJob] = await db
      .insert(schema.sysJobLogs)
      .values(jobLog(cleanupJob.id, daysAgo(50), JOB_LOG_STATUSES.SUCCESS))
      .returning({ id: schema.sysJobLogs.id });

    await updateJob({ retryAttempts: 1 });
    await startWorker();
    const failed = await runCleanup();
    expect(failed.status).toBe(JOB_LOG_STATUSES.FAILED);
    expect(failed.resultSummary).toContain(
      `配置 ${key} 非法（来源=config），扫描 0 条，删除 0 条，已跳过`,
    );
    expect(failed.resultSummary).toContain(
      "登录日志：保留期 90 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(failed.resultSummary).toContain(
      "任务日志：保留期 30 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(finalFailures).toEqual([
      expect.objectContaining({ logId: failed.id, errorMessage: failed.resultSummary }),
    ]);
    expect(await countFixtureAuditLogs()).toBe(1);
    expect(
      await db.$count(
        schema.sysLoginLogs,
        eq(schema.sysLoginLogs.username, "log-retention-fixture"),
      ),
    ).toBe(0);
    expect(await db.$count(schema.sysJobLogs, eq(schema.sysJobLogs.id, expiredJob!.id))).toBe(0);
  });

  it("isolates a database error and reports already committed deletions", async () => {
    const { db, pool } = harness;
    const old = auditLog(daysAgo(200));
    await db.insert(schema.sysAuditLogs).values(Array.from({ length: 100 }, () => old));
    await db.insert(schema.sysAuditLogs).values({ ...old, path: "/fixture/fail-delete" });
    await db.insert(schema.sysLoginLogs).values(loginLog(daysAgo(100)));
    await pool.query(`
      CREATE FUNCTION reject_fixture_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'fixture rejected Audit Log deletion';
      END;
      $$;
      CREATE TRIGGER reject_fixture_delete BEFORE DELETE ON sys_audit_logs
      FOR EACH ROW WHEN (OLD.path = '/fixture/fail-delete') EXECUTE FUNCTION reject_fixture_delete();
    `);

    await updateJob({ payload: { batchSize: 100 }, retryAttempts: 1 });
    await startWorker();
    const failed = await runCleanup();
    expect(failed.status).toBe(JOB_LOG_STATUSES.FAILED);
    expect(failed.resultSummary).toContain(
      "扫描 100 条，删除 100 条，处理失败：fixture rejected Audit Log deletion",
    );
    expect(failed.resultSummary).toContain(
      "登录日志：保留期 90 天（来源=default），扫描 1 条，删除 1 条",
    );
    expect(failed.resultSummary).toContain(
      "任务日志：保留期 30 天（来源=default），扫描 0 条，删除 0 条",
    );
    expect(await countFixtureAuditLogs()).toBe(1);
  });

  it("stops at a batch boundary on Worker timeout while retaining committed progress", async () => {
    const { db, pool } = harness;
    const old = loginLog(daysAgo(100));
    await db.insert(schema.sysAuditLogs).values(auditLog(daysAgo(200)));
    await db.insert(schema.sysLoginLogs).values(Array.from({ length: 100 }, () => old));
    await db.insert(schema.sysLoginLogs).values({ ...old, failReason: "block-cleanup" });
    await db.insert(schema.sysLoginLogs).values(Array.from({ length: 149 }, () => old));
    const [expiredJob] = await db
      .insert(schema.sysJobLogs)
      .values(jobLog(cleanupJob.id, daysAgo(31), JOB_LOG_STATUSES.SUCCESS))
      .returning({ id: schema.sysJobLogs.id });
    const countFixtureLoginLogs = () =>
      db.$count(schema.sysLoginLogs, eq(schema.sysLoginLogs.username, old.username));
    await pool.query(`
      CREATE FUNCTION block_fixture_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(714);
        RETURN OLD;
      END;
      $$;
      CREATE TRIGGER block_fixture_delete BEFORE DELETE ON sys_login_logs
      FOR EACH ROW WHEN (OLD.fail_reason = 'block-cleanup') EXECUTE FUNCTION block_fixture_delete();
    `);

    // The Worker records a timeout before the in-flight statement settles.
    const settled = Promise.withResolvers<void>();
    const registry = harness.jobsModule.jobHandlerRegistry;
    const getHandler = registry.get;
    registry.get = (key) => {
      const handler = getHandler(key);
      if (handler?.handlerKey !== HANDLER_KEY) return handler;
      return {
        ...handler,
        async execute(payload, context) {
          try {
            return await handler.execute(payload, context);
          } finally {
            settled.resolve();
          }
        },
      };
    };
    await updateJob({ payload: { batchSize: 100 }, retryAttempts: 1, timeoutMs: 3_000 });
    await startWorker();

    const lock = await pool.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT pg_advisory_xact_lock(714)");
      const timedOut = await runCleanup();
      expect(timedOut.status).toBe(JOB_LOG_STATUSES.FAILED);
      expect(timedOut.resultSummary).toContain("定时任务执行超时");
      expect(timedOut.resultSummary).toContain(
        "截至超时已确认的分表进度。已开始的短语句可能在超时后完成。",
      );
      expect(timedOut.resultSummary).toContain(
        "操作审计日志：保留期 180 天（来源=default），扫描 1 条，删除 1 条，已处理",
      );
      expect(timedOut.resultSummary).toContain(
        "登录日志：保留期 90 天（来源=default），扫描 100 条，删除 100 条，处理中",
      );
      expect(timedOut.resultSummary).toContain(
        "任务日志：留存期未确定，扫描 0 条，删除 0 条，未处理",
      );
      expect(finalFailures).toEqual([
        expect.objectContaining({ logId: timedOut.id, errorMessage: timedOut.resultSummary }),
      ]);
      expect(await countFixtureAuditLogs()).toBe(0);
      expect(await countFixtureLoginLogs()).toBe(150);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }

    await settled.promise;
    expect(await countFixtureLoginLogs()).toBe(50);
    expect(await db.$count(schema.sysJobLogs, eq(schema.sysJobLogs.id, expiredJob!.id))).toBe(1);
  });
});
