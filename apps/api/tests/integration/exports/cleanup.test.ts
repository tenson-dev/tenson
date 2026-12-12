import { schema, seedRbacCore } from "@workspace/db";
import {
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  JOB_LOG_STATUSES,
  SCHEDULED_JOB_STATUSES,
} from "@workspace/shared";
import { exportRetentionDaysSetting } from "@workspace/shared/settings";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe("Spec 08-05 — Expired Export & File Cleanup Scheduled Job and System Setting Retention Sync", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 0,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("seeds the daily Scheduled Job, cleans expired objects, and applies code defaults, live settings and payload retention", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const adminId = harness.seeded!.superAdminUserId;
    const rootDeptId = harness.seeded!.rootDepartment.id;

    // The daily Scheduled Job starts with the code default and has no persisted override.
    const { key } = exportRetentionDaysSetting;
    const retentionOverrides = () =>
      harness.db.select().from(schema.sysConfigs).where(eq(schema.sysConfigs.configKey, key));
    expect(await retentionOverrides()).toEqual([]);

    const seededCleanupJobs = await harness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS));
    expect(seededCleanupJobs).toHaveLength(1);
    const cleanupJob = seededCleanupJobs[0]!;
    expect(cleanupJob.status).toBe(SCHEDULED_JOB_STATUSES.ENABLED);
    expect(cleanupJob.cronExpression).toBe("0 3 * * *");

    // Re-run seedRbacCore to guarantee zero duplicates
    await seedRbacCore(harness.db);
    const afterReseedJobs = await harness.db
      .select({ id: schema.sysJobs.id })
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS));
    expect(afterReseedJobs).toHaveLength(1);
    expect(await retentionOverrides()).toEqual([]);

    // 2. Seed 5 real S3 objects + DB records across expired, active-3d, error-report, pending, and permanent attachment
    const now = Date.now();
    const putSampleObject = async (key: string) => {
      await rustfs.storage.putObject({
        key,
        body: Buffer.from(`sample:${key}`),
        contentType: "application/octet-stream",
      });
    };

    const expiredExportKey = "export_artifact/2026/01/01/expired-export.xlsx";
    const threeDayExportKey = "export_artifact/2026/05/29/three-day-export.xlsx";
    const expiredReportKey = "import_error_report/2026/01/01/expired-report.xlsx";
    const stalePendingKey = "general_attachment/2026/01/01/stale-pending.png";
    const permanentKey = "general_attachment/2026/05/01/permanent-doc.pdf";

    await Promise.all([
      putSampleObject(expiredExportKey),
      putSampleObject(threeDayExportKey),
      putSampleObject(expiredReportKey),
      putSampleObject(stalePendingKey),
      putSampleObject(permanentKey),
    ]);

    const [expiredExportFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: expiredExportKey,
        originalName: "expired-export.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        status: FILE_STATUSES.READY,
        deptId: rootDeptId,
        createdBy: adminId,
        expiresAt: new Date(now - 2 * MS_PER_DAY),
        createdAt: new Date(now - 9 * MS_PER_DAY),
      })
      .returning();

    const [threeDayExportFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: threeDayExportKey,
        originalName: "three-day-export.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        status: FILE_STATUSES.READY,
        deptId: rootDeptId,
        createdBy: adminId,
        expiresAt: new Date(now + 4 * MS_PER_DAY),
        createdAt: new Date(now - 3 * MS_PER_DAY),
      })
      .returning();

    const [expiredReportFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: expiredReportKey,
        originalName: "expired-report.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
        status: FILE_STATUSES.READY,
        deptId: rootDeptId,
        createdBy: adminId,
        expiresAt: new Date(now - 60_000),
        createdAt: new Date(now - 2 * MS_PER_DAY),
      })
      .returning();

    const [stalePendingFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: stalePendingKey,
        originalName: "stale-pending.png",
        mimeType: "image/png",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
        status: FILE_STATUSES.PENDING,
        deptId: rootDeptId,
        createdBy: adminId,
        expiresAt: new Date(now - 60_000),
        createdAt: new Date(now - 2 * MS_PER_DAY),
      })
      .returning();

    const [permanentFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: permanentKey,
        originalName: "permanent-doc.pdf",
        mimeType: "application/pdf",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
        status: FILE_STATUSES.READY,
        deptId: rootDeptId,
        createdBy: adminId,
        expiresAt: null,
        createdAt: new Date(now - 30 * MS_PER_DAY),
      })
      .returning();

    const [expiredJobRow] = await harness.db
      .insert(schema.sysExportJobs)
      .values({
        bizType: EXPORT_BIZ_TYPES.USERS,
        fileName: "expired-export.xlsx",
        queryParams: {},
        status: EXPORT_JOB_STATUSES.COMPLETED,
        totalRows: 100,
        fileId: expiredExportFile!.id,
        createdBy: adminId,
        expiresAt: new Date(now - 2 * MS_PER_DAY),
        createdAt: new Date(now - 9 * MS_PER_DAY),
        finishedAt: new Date(now - 9 * MS_PER_DAY),
      })
      .returning();

    const [threeDayJobRow] = await harness.db
      .insert(schema.sysExportJobs)
      .values({
        bizType: EXPORT_BIZ_TYPES.USERS,
        fileName: "three-day-export.xlsx",
        queryParams: {},
        status: EXPORT_JOB_STATUSES.COMPLETED,
        totalRows: 200,
        fileId: threeDayExportFile!.id,
        createdBy: adminId,
        expiresAt: new Date(now + 4 * MS_PER_DAY),
        createdAt: new Date(now - 3 * MS_PER_DAY),
        finishedAt: new Date(now - 3 * MS_PER_DAY),
      })
      .returning();

    const scheduledWorker = harness.jobsModule.startWorker();
    const exportWorker = harness.exportsModule.startWorker();

    try {
      await Promise.all([scheduledWorker.waitUntilReady(), exportWorker.waitUntilReady()]);

      const triggerCleanupAndWaitForLog = async (expectedLogCount: number) => {
        const runRes = await admin.json(`/api/monitor/jobs/${cleanupJob.id}/run`, "POST");
        expect(runRes.status).toBe(202);

        await waitForCondition(async () => {
          const logs = await harness.db
            .select({ status: schema.sysJobLogs.status })
            .from(schema.sysJobLogs)
            .where(
              and(
                eq(schema.sysJobLogs.jobId, cleanupJob.id),
                eq(schema.sysJobLogs.status, JOB_LOG_STATUSES.SUCCESS),
              ),
            );
          return logs.length >= expectedLogCount;
        }, 15_000);

        const [latestLog] = await harness.db
          .select()
          .from(schema.sysJobLogs)
          .where(eq(schema.sysJobLogs.jobId, cleanupJob.id))
          .orderBy(desc(schema.sysJobLogs.id))
          .limit(1);
        return latestLog!;
      };

      // 3. Run in dryRun=true mode -> zero objects deleted, zero DB statuses changed
      const patchDryRun = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
        payload: { dryRun: true },
      });
      expect(patchDryRun.status).toBe(200);

      const dryRunLog = await triggerCleanupAndWaitForLog(1);
      expect(dryRunLog.resultSummary).toContain("[dryRun]");
      expect(dryRunLog.resultSummary).toContain("保留期 7 天");
      expect(dryRunLog.resultSummary).toContain("扫描到过期导出任务 1 条");
      expect(dryRunLog.resultSummary).toContain("待清理文件对象 3 个");

      expect((await rustfs.storage.headObject(expiredExportKey)).exists).toBe(true);
      expect((await rustfs.storage.headObject(expiredReportKey)).exists).toBe(true);
      expect((await rustfs.storage.headObject(stalePendingKey)).exists).toBe(true);

      const [stillCompleted] = await harness.db
        .select({ status: schema.sysExportJobs.status })
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, expiredJobRow!.id));
      expect(stillCompleted?.status).toBe(EXPORT_JOB_STATUSES.COMPLETED);

      // 4. Switch to real cleanup (dryRun=false) -> purges the 3 expired items, keeps 3-day export & permanent attachment
      const patchLive = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
        payload: { dryRun: false },
      });
      expect(patchLive.status).toBe(200);

      const liveLog = await triggerCleanupAndWaitForLog(2);
      expect(liveLog.resultSummary).toContain("保留期 7 天");
      expect(liveLog.resultSummary).toContain("来源=default");
      expect(liveLog.resultSummary).toContain("删除存储对象 3 个");

      expect((await rustfs.storage.headObject(expiredExportKey)).exists).toBe(false);
      expect((await rustfs.storage.headObject(expiredReportKey)).exists).toBe(false);
      expect((await rustfs.storage.headObject(stalePendingKey)).exists).toBe(false);
      expect((await rustfs.storage.headObject(threeDayExportKey)).exists).toBe(true);
      expect((await rustfs.storage.headObject(permanentKey)).exists).toBe(true);

      const checkJobStatus = async (id: number) => {
        const [row] = await harness.db
          .select({ status: schema.sysExportJobs.status })
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, id));
        return row?.status;
      };
      const checkFileStatus = async (id: number) => {
        const [row] = await harness.db
          .select({ status: schema.sysFiles.status })
          .from(schema.sysFiles)
          .where(eq(schema.sysFiles.id, id));
        return row?.status;
      };

      expect(await checkJobStatus(expiredJobRow!.id)).toBe(EXPORT_JOB_STATUSES.EXPIRED);
      expect(await checkFileStatus(expiredExportFile!.id)).toBe(FILE_STATUSES.CLEANED);
      expect(await checkFileStatus(expiredReportFile!.id)).toBe(FILE_STATUSES.CLEANED);
      expect(await checkFileStatus(stalePendingFile!.id)).toBe(FILE_STATUSES.CLEANED);
      expect(await checkJobStatus(threeDayJobRow!.id)).toBe(EXPORT_JOB_STATUSES.COMPLETED);
      expect(await checkFileStatus(threeDayExportFile!.id)).toBe(FILE_STATUSES.READY);
      expect(await checkFileStatus(permanentFile!.id)).toBe(FILE_STATUSES.READY);

      // The running Export Job Worker uses the new default when assigning expiry to new artifacts.
      const updateCfgRes = await admin.json("/api/settings/retention", "PATCH", { [key]: 2 });
      expect(updateCfgRes.status).toBe(200);

      const freshExportRes = await admin.request("/api/users/export");
      expect(freshExportRes.status).toBe(202);
      const freshAccepted = (await freshExportRes.json()) as { job: { id: number } };

      await waitForCondition(async () => {
        const [row] = await harness.db
          .select({ status: schema.sysExportJobs.status })
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, freshAccepted.job.id));
        return row?.status === EXPORT_JOB_STATUSES.COMPLETED;
      }, 15_000);

      const [freshJob] = await harness.db
        .select()
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, freshAccepted.job.id));
      expect(freshJob?.expiresAt).not.toBeNull();
      const remainingDays = (freshJob!.expiresAt!.getTime() - Date.now()) / MS_PER_DAY;
      expect(remainingDays).toBeGreaterThan(1.9);
      expect(remainingDays).toBeLessThan(2.1);

      const overridePayload = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
        payload: { retentionDays: 14, dryRun: false },
      });
      expect(overridePayload.status).toBe(200);
      const overrideLog = await triggerCleanupAndWaitForLog(3);
      expect(overrideLog.resultSummary).toContain("保留期 14 天，来源=payload");
      expect(await checkJobStatus(threeDayJobRow!.id)).toBe(EXPORT_JOB_STATUSES.COMPLETED);
      expect((await rustfs.storage.headObject(threeDayExportKey)).exists).toBe(true);

      const restorePayload = await admin.json(`/api/monitor/jobs/${cleanupJob.id}`, "PATCH", {
        payload: { dryRun: false },
      });
      expect(restorePayload.status).toBe(200);
      const tightenedLog = await triggerCleanupAndWaitForLog(4);
      expect(tightenedLog.resultSummary).toContain("保留期 2 天，来源=config");
      expect(tightenedLog.resultSummary).toContain("删除存储对象 1 个");

      expect(await checkJobStatus(threeDayJobRow!.id)).toBe(EXPORT_JOB_STATUSES.EXPIRED);
      expect(await checkFileStatus(threeDayExportFile!.id)).toBe(FILE_STATUSES.CLEANED);
      expect((await rustfs.storage.headObject(threeDayExportKey)).exists).toBe(false);

      // Newly created Export Job and permanent attachment remain untouched
      expect(await checkJobStatus(freshAccepted.job.id)).toBe(EXPORT_JOB_STATUSES.COMPLETED);
      expect(await checkFileStatus(permanentFile!.id)).toBe(FILE_STATUSES.READY);
      expect((await rustfs.storage.headObject(permanentKey)).exists).toBe(true);
    } finally {
      await Promise.allSettled([scheduledWorker.close(), exportWorker.close()]);
    }
  }, 120_000);
  it("aborts object cleanup at the deadline and records confirmed progress in the request Locale", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const [job] = await harness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS));
    const [file] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: "test/timeout-cleanup.xlsx",
        originalName: "timeout-cleanup.xlsx",
        mimeType: "application/octet-stream",
        sizeBytes: 1,
        bizType: FILE_BIZ_TYPES.EXPORT_ARTIFACT,
        status: FILE_STATUSES.READY,
        expiresAt: new Date(Date.now() - MS_PER_DAY),
        deptId: harness.seeded!.rootDepartment.id,
        createdBy: harness.seeded!.superAdminUserId,
      })
      .returning();

    const set = await admin.json(`/api/monitor/jobs/${job!.id}`, "PATCH", {
      status: SCHEDULED_JOB_STATUSES.PAUSED,
      payload: { dryRun: false },
      retryAttempts: 1,
      timeoutMs: 1000,
    });
    expect(set.status).toBe(200);
    const storageAborted = Promise.withResolvers<void>();
    const deletion = vi
      .spyOn(rustfs.storage, "deleteObjects")
      .mockImplementation(async (_keys, signal, onProgress) => {
        expect(signal).toBeDefined();
        onProgress?.(1);
        return new Promise<never>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              storageAborted.resolve();
              reject(signal.reason);
            },
            { once: true },
          );
        });
      });

    const worker = harness.jobsModule.startWorker();
    try {
      await worker.waitUntilReady();
      const response = await admin.json(`/api/monitor/jobs/${job!.id}/run`, "POST", undefined, {
        "accept-language": "en-US",
      });
      expect(response.status).toBe(202);
      const { bullJobId } = (await response.json()) as { bullJobId: string };
      const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
      await waitForCondition(
        async () => (await (await queue.getJob(bullJobId))?.getState()) === "failed",
        5000,
      );
      expect(deletion).toHaveBeenCalled();
      await storageAborted.promise;

      const [log] = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, job!.id))
        .orderBy(desc(schema.sysJobLogs.id))
        .limit(1);
      expect(log?.resultSummary).toContain("Scheduled Job timed out");
      expect(log?.resultSummary).toContain(
        "Confirmed before timeout: scanned 0 Export Jobs and 1 files, deleted 1 objects",
      );
      const [saved] = await harness.db
        .select({ status: schema.sysFiles.status })
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, file!.id));
      expect(saved?.status).toBe(FILE_STATUSES.READY);
    } finally {
      deletion.mockRestore();
      await worker.close();
    }
  });
});
