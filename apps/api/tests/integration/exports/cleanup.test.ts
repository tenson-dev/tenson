import { DeleteBucketPolicyCommand, PutBucketPolicyCommand, S3Client } from "@aws-sdk/client-s3";
import { schema, seedRbacCore } from "@tenson/db";
import {
  EXPORT_BIZ_TYPES,
  EXPORT_JOB_STATUSES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  JOB_LOG_STATUSES,
  SCHEDULED_JOB_STATUSES,
} from "@tenson/shared";
import { exportRetentionDaysSetting } from "@tenson/shared/settings";
import { and, desc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { storageExtensions } from "../../../src/lib/runtime/storage";
import { createConfigValues } from "../../../src/modules/configs/values";
import { BUILTIN_JOB_HANDLER_KEYS } from "../../../src/modules/jobs/registry";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import {
  createFileStorageService,
  createS3ObjectStorageClient,
} from "../../../src/modules/storage";
import { uploadAttachment } from "../../support/file-upload";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";
import { exportFilteredUsers } from "../../support/user-export";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

describe("Spec 08-05 — Expired Export & File Cleanup Scheduled Job and System Setting Retention Sync", () => {
  let rustfs: RustFsTestContainer;
  let harness: ApiTestHarness;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      enableDemoModules: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 0,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("keeps deletion failures retryable if RustFS rejects the whole request", async () => {
    const storage = createS3ObjectStorageClient({
      ...rustfs.config,
      bucket: `${rustfs.config.bucket}-absent`,
    });
    const settings = createSettingsReader(createConfigValues(harness.db, harness.redis));
    const files = createFileStorageService({
      extensions: storageExtensions,
      db: harness.db,
      storage,
      settings,
    });
    const now = new Date();
    const [file] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: "general_attachment/not-confirmed.txt",
        originalName: "not-confirmed.txt",
        mimeType: "text/plain",
        sizeBytes: 1,
        createdBy: harness.seeded!.superAdminUserId,
        deptId: harness.seeded!.rootDepartment.id,
        expiresAt: now,
      })
      .returning();
    try {
      const failed = await files.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
      expect(failed).toMatchObject({ failedFileCount: 1, updatedFileCount: 0 });
      const retried = await createFileStorageService({
        extensions: storageExtensions,
        db: harness.db,
        storage: rustfs.storage,
        settings,
      }).purgeExpiredFiles({ now, exportCutoff: new Date(0) });
      expect(retried).toMatchObject({ failedFileCount: 0, updatedFileCount: 1 });
      const [record] = await harness.db
        .select()
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, file!.id));
      expect(record?.status).toBe(FILE_STATUSES.CLEANED);
    } finally {
      storage.close();
    }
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

    // 2. Seed 5 real S3 objects + DB records across expired, active-3d, error-report, pending, and standalone file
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
    const standaloneKey = "standalone/2026/05/01/standalone-doc.pdf";

    await Promise.all([
      putSampleObject(expiredExportKey),
      putSampleObject(threeDayExportKey),
      putSampleObject(expiredReportKey),
      putSampleObject(stalePendingKey),
      putSampleObject(standaloneKey),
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

    const [standaloneFile] = await harness.db
      .insert(schema.sysFiles)
      .values({
        objectKey: standaloneKey,
        originalName: "standalone-doc.pdf",
        mimeType: "application/pdf",
        sizeBytes: 64,
        bizType: FILE_BIZ_TYPES.STANDALONE,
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

      // 4. Switch to real cleanup (dryRun=false) -> purges the 3 expired items, keeps 3-day export & standalone file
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
      expect((await rustfs.storage.headObject(standaloneKey)).exists).toBe(true);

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
      expect(await checkFileStatus(standaloneFile!.id)).toBe(FILE_STATUSES.READY);

      // The running Export Job Worker uses the new default when assigning expiry to new artifacts.
      const updateCfgRes = await admin.json("/api/settings/retention", "PATCH", { [key]: 2 });
      expect(updateCfgRes.status).toBe(200);

      const freshExportRes = await exportFilteredUsers(admin);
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

      // Newly created Export Job and standalone file remain untouched
      expect(await checkJobStatus(freshAccepted.job.id)).toBe(EXPORT_JOB_STATUSES.COMPLETED);
      expect(await checkFileStatus(standaloneFile!.id)).toBe(FILE_STATUSES.READY);
      expect((await rustfs.storage.headObject(standaloneKey)).exists).toBe(true);
    } finally {
      await Promise.allSettled([scheduledWorker.close(), exportWorker.close()]);
    }
  }, 120_000);

  async function prepareCleanup() {
    const admin = await harness.signIn("admin", "Admin123!");
    const [cleanup] = await harness.db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, BUILTIN_JOB_HANDLER_KEYS.CLEANUP_EXPIRED_EXPORTS));
    const jobPath = `/api/monitor/jobs/${cleanup!.id}`;
    const run = async (dryRun = false) => {
      const configured = await admin.json(jobPath, "PATCH", {
        status: SCHEDULED_JOB_STATUSES.PAUSED,
        retryAttempts: 1,
        payload: { dryRun },
      });
      expect(configured.status).toBe(200);
      const response = await admin.json(`${jobPath}/run`, "POST");
      expect(response.status).toBe(202);
      const { bullJobId } = (await response.json()) as { bullJobId: string };
      const queue = harness.jobsModule.scheduledJobsQueue.getQueue();
      await waitForCondition(async () => {
        const state = await (await queue.getJob(bullJobId))?.getState();
        return state === "completed" || state === "failed";
      }, 15_000);
      const [log] = await harness.db
        .select()
        .from(schema.sysJobLogs)
        .where(eq(schema.sysJobLogs.jobId, cleanup!.id))
        .orderBy(desc(schema.sysJobLogs.id))
        .limit(1);
      return log!;
    };

    async function runWithDeniedDeletes(keys: string[]) {
      const { endpoint, region, bucket, accessKey, secretKey } = rustfs.config;
      const client = new S3Client({
        endpoint,
        region,
        forcePathStyle: true,
        credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
      });

      try {
        await client.send(
          new PutBucketPolicyCommand({
            Bucket: bucket,
            Policy: JSON.stringify({
              Version: "2012-10-17",
              Statement: [
                {
                  Effect: "Deny",
                  Principal: "*",
                  Action: ["s3:DeleteObject"],
                  Resource: keys.map((key) => `arn:aws:s3:::${bucket}/${key}`),
                },
              ],
            }),
          }),
        );
        try {
          return await run();
        } finally {
          await client.send(new DeleteBucketPolicyCommand({ Bucket: bucket }));
        }
      } finally {
        client.destroy();
      }
    }
    return { admin, run, runWithDeniedDeletes };
  }

  it("cleans abandoned uploads, detached attachments and deleted standalone files, retrying only failed RustFS deletions", async () => {
    const { admin, run, runWithDeniedDeletes } = await prepareCleanup();
    const readFile = async (id: number) => {
      const [file] = await harness.db
        .select()
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, id));
      return file!;
    };
    const upload = async (confirm: boolean) =>
      readFile(await uploadAttachment(admin, "abandoned attachment", "contract.txt", { confirm }));
    const pending = await upload(false);
    const abandoned = await upload(true);
    const missing = await upload(true);
    const ids = [pending.id, abandoned.id, missing.id];
    const exists = async (file: schema.FileRow) =>
      (await rustfs.storage.headObject(file.objectKey)).exists;
    const worker = harness.jobsModule.startWorker();
    try {
      await worker.waitUntilReady();
      expect((await run()).resultSummary).toContain("扫描文件 0 个");
      expect(await exists(abandoned)).toBe(true);
      expect(await exists(pending)).toBe(true);

      await harness.db
        .update(schema.sysFiles)
        .set({ expiresAt: new Date() })
        .where(inArray(schema.sysFiles.id, ids));
      expect((await run(true)).resultSummary).toContain("待清理文件对象 3 个");
      expect(await exists(abandoned)).toBe(true);
      expect(await exists(pending)).toBe(true);
      expect((await readFile(abandoned.id)).status).toBe(FILE_STATUSES.READY);
      expect((await readFile(pending.id)).status).toBe(FILE_STATUSES.PENDING);

      await harness.db.transaction(async (tx) => {
        await tx
          .select({ id: schema.sysFiles.id })
          .from(schema.sysFiles)
          .where(inArray(schema.sysFiles.id, ids))
          .for("update");
        const skipped = await run();
        expect(skipped.status).toBe(JOB_LOG_STATUSES.SUCCESS);
        expect(skipped.resultSummary).toContain("跳过 3 个");
        expect(await exists(pending)).toBe(true);
        expect(await exists(abandoned)).toBe(true);
      });

      const detached = await upload(true);
      const recordNo = "HT-05-CLEANUP";
      const path = `/api/attachment-examples/${recordNo}`;
      expect(
        (
          await admin.json("/api/attachment-examples", "POST", {
            recordNo,
            body: [detached.id],
            supplements: [],
          })
        ).status,
      ).toBe(201);
      // The preview sees four expired files but the record still uses its main document.
      await harness.db
        .update(schema.sysFiles)
        .set({ expiresAt: new Date() })
        .where(eq(schema.sysFiles.id, detached.id));
      const preview = await run(true);
      expect(preview.resultSummary).toContain("扫描文件 4 个");
      expect(preview.resultSummary).toContain("待清理文件对象 3 个");
      expect(preview.resultSummary).toContain("跳过 1 个");
      expect((await readFile(detached.id)).status).toBe(FILE_STATUSES.READY);
      expect(await exists(detached)).toBe(true);
      const beforeDetach = Date.now();
      expect(
        (await admin.json(path, "PATCH", { expected: { body: [detached.id] }, body: [] })).status,
      ).toBe(200);
      const expiry = (await readFile(detached.id)).expiresAt!.getTime();
      expect(expiry).toBeGreaterThanOrEqual(beforeDetach);
      expect(expiry).toBeLessThanOrEqual(Date.now());
      expect(await exists(detached)).toBe(true);

      const standalone = async (name: string) =>
        readFile(await uploadAttachment(admin, "original", name, { bizType: "standalone" }));
      const kept = await standalone("keep.txt");
      const removed = await standalone("remove.txt");
      const gone = await standalone("already-gone.txt");
      const denied = await standalone("retry.txt");
      for (const file of [removed, gone, denied]) {
        expect((await admin.json(`/api/files/${file.id}`, "DELETE")).status).toBe(202);
      }
      const deletionPreview = await run(true);
      expect(deletionPreview.resultSummary).toContain("待清理文件对象 7 个");
      for (const file of [kept, removed, gone, denied]) {
        expect(await exists(file)).toBe(true);
        expect((await readFile(file.id)).status).toBe(FILE_STATUSES.READY);
      }

      // Force a real mixed response from RustFS without replacing the storage adapter.
      await rustfs.storage.deleteObject(missing.objectKey);
      await rustfs.storage.deleteObject(gone.objectKey);
      const partial = await runWithDeniedDeletes([
        abandoned.objectKey,
        detached.objectKey,
        denied.objectKey,
      ]);
      expect(partial.status).toBe(JOB_LOG_STATUSES.FAILED);
      expect(await exists(pending)).toBe(false);
      expect(await exists(abandoned)).toBe(true);
      expect((await readFile(pending.id)).status).toBe(FILE_STATUSES.CLEANED);
      expect((await readFile(missing.id)).status).toBe(FILE_STATUSES.CLEANED);
      expect((await readFile(abandoned.id)).status).toBe(FILE_STATUSES.PENDING_CLEANUP);
      expect(await exists(detached)).toBe(true);
      expect((await admin.request(`/api/files/${detached.id}/download-url`)).status).toBe(404);
      expect(await (await admin.request(path)).json()).toMatchObject({ body: [] });
      for (const file of [removed, gone]) {
        expect(await exists(file)).toBe(false);
        expect((await readFile(file.id)).status).toBe(FILE_STATUSES.CLEANED);
        expect((await admin.request(`/api/files/${file.id}`)).status).toBe(404);
        expect((await admin.json(`/api/files/${file.id}`, "DELETE")).status).toBe(404);
      }
      expect(await exists(denied)).toBe(true);
      // A storage failure must not bring a deleted file or a detached attachment back.
      for (const file of [denied, detached, abandoned]) {
        expect((await admin.request(`/api/files/${file.id}`)).status).toBe(404);
      }
      expect(partial.resultSummary).toContain("扫描文件 7 个");
      expect(partial.resultSummary).toContain("跳过 0 个");
      expect(partial.resultSummary).toContain("标记文件已清理 4 条");
      expect(partial.resultSummary).toContain("失败 3 个");
      expect(partial.resultSummary).not.toContain(abandoned.objectKey);
      expect(partial.resultSummary).not.toContain(denied.objectKey);

      const retried = await run();
      expect(retried.status).toBe(JOB_LOG_STATUSES.SUCCESS);
      expect(retried.resultSummary).toContain("扫描文件 3 个");
      expect(retried.resultSummary).toContain("失败 0 个");
      expect((await readFile(abandoned.id)).status).toBe(FILE_STATUSES.CLEANED);
      expect(await exists(abandoned)).toBe(false);
      expect(await exists(detached)).toBe(false);
      expect((await readFile(detached.id)).status).toBe(FILE_STATUSES.CLEANED);
      expect(await exists(denied)).toBe(false);
      expect((await readFile(denied.id)).status).toBe(FILE_STATUSES.CLEANED);
      expect(await (await admin.request("/api/files?keyword=retry.txt")).json()).toMatchObject({
        total: 0,
        items: [],
      });
      const download = await admin.request(`/api/files/${abandoned.id}/download-url`);
      expect(download.status).toBe(404);
      expect((await run()).resultSummary).toContain("扫描文件 0 个");
      expect(await exists(kept)).toBe(true);
      expect((await admin.request(`/api/files/${kept.id}/download-url`)).status).toBe(200);
    } finally {
      await worker.close();
    }
  });

  it("expires only confirmed Export Jobs and retries unconfirmed artifacts and legacy reports alongside new reports", async () => {
    const { admin, run, runWithDeniedDeletes } = await prepareCleanup();
    const attachment = await uploadAttachment(admin, "still referenced");
    const record = await admin.json("/api/attachment-examples", "POST", {
      recordNo: "EXCEL-RETAIN",
      supplements: [attachment],
    });
    expect(record.status).toBe(201);

    const { sysFiles, sysExportJobs } = schema;
    const createdBy = harness.seeded!.superAdminUserId;
    const expiresAt = new Date();
    const artifacts = ["deleted", "absent", "denied", "locked"];
    const files = await harness.db
      .insert(sysFiles)
      .values(
        [...artifacts, "report", "legacy-report", "absent-report"].map((name) => ({
          objectKey: `cleanup/${name}.xlsx`,
          originalName: `${name}.xlsx`,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          sizeBytes: 1,
          bizType: artifacts.includes(name)
            ? FILE_BIZ_TYPES.EXPORT_ARTIFACT
            : FILE_BIZ_TYPES.IMPORT_ERROR_REPORT,
          importModule: name === "report" ? "users" : null,
          status: FILE_STATUSES.READY,
          deptId: harness.seeded!.rootDepartment.id,
          createdBy,
          expiresAt,
        })),
      )
      .returning();
    for (const file of files) {
      if (!file.originalName.startsWith("absent")) {
        await rustfs.storage.putObject({
          key: file.objectKey,
          body: "x",
          contentType: file.mimeType,
        });
      }
    }
    await harness.db.insert(sysExportJobs).values(
      files
        .filter((file) => file.bizType === FILE_BIZ_TYPES.EXPORT_ARTIFACT)
        .map((file) => ({
          bizType: EXPORT_BIZ_TYPES.USERS,
          fileId: file.id,
          fileName: file.originalName,
          status: EXPORT_JOB_STATUSES.COMPLETED,
          createdBy,
          expiresAt,
        })),
    );

    async function verifyCleanup(names: string[], cleaned: boolean) {
      const states = await harness.db
        .select({ file: sysFiles.status, job: sysExportJobs.status, key: sysFiles.objectKey })
        .from(sysFiles)
        .leftJoin(sysExportJobs, eq(sysFiles.id, sysExportJobs.fileId))
        .where(
          inArray(
            sysFiles.objectKey,
            names.map((name) => `cleanup/${name}.xlsx`),
          ),
        );
      expect(states).toHaveLength(names.length);
      for (const state of states) {
        expect(state.file).toBe(
          cleaned ? "cleaned" : state.key.endsWith("locked.xlsx") ? "ready" : "pending_cleanup",
        );
        expect(state.job).toBe(
          state.key.endsWith("report.xlsx") ? null : cleaned ? "expired" : "completed",
        );
        expect((await rustfs.storage.headObject(state.key)).exists).toBe(!cleaned);
      }
    }

    const worker = harness.jobsModule.startWorker();
    try {
      await worker.waitUntilReady();
      const partial = await harness.db.transaction(async (tx) => {
        await tx
          .select()
          .from(sysFiles)
          .where(eq(sysFiles.objectKey, "cleanup/locked.xlsx"))
          .for("update");
        return runWithDeniedDeletes(["cleanup/denied.xlsx", "cleanup/legacy-report.xlsx"]);
      });
      expect(partial.status).toBe(JOB_LOG_STATUSES.FAILED);
      expect(partial.resultSummary).toContain("扫描导出任务 4 条、扫描文件 7 个");
      expect(partial.resultSummary).toContain(
        "标记任务过期 2 条、标记文件已清理 4 条、跳过 1 个、失败 2 个",
      );
      await verifyCleanup(["deleted", "absent", "report", "absent-report"], true);
      await verifyCleanup(["denied", "locked", "legacy-report"], false);

      const retried = await run();
      expect(retried.status).toBe(JOB_LOG_STATUSES.SUCCESS);
      expect(retried.resultSummary).toContain("扫描导出任务 2 条、扫描文件 3 个");
      expect(retried.resultSummary).toContain(
        "标记任务过期 2 条、标记文件已清理 3 条、跳过 0 个、失败 0 个",
      );
      await verifyCleanup(["denied", "locked", "legacy-report"], true);
      const link = await admin.request(`/api/files/${attachment}/download-url`);
      expect(link.status).toBe(200);
      const { downloadUrl } = (await link.json()) as { downloadUrl: string };
      expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
    } finally {
      await worker.close();
    }
  });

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
      expect(saved?.status).toBe(FILE_STATUSES.PENDING_CLEANUP);
    } finally {
      deletion.mockRestore();
      await worker.close();
    }
  });
});
