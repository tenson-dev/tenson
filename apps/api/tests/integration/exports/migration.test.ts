import { migrateDatabase, schema } from "@workspace/db";
import { migrateTestDatabaseThrough } from "@workspace/db/testing";
import { EXPORT_BIZ_TYPES, XLSX_MIME_TYPE } from "@workspace/shared";
import { asc, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { expect, it } from "vitest";

import { exportQueueJobId } from "../../../src/modules/exports/queue";
import { createApiTestHarness, waitForCondition } from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";
import { insertPreSoftDeleteUser, seedPreSoftDeleteSystem } from "../../support/legacy-seed";

it("migrates only active Export Jobs and retries a failed upload using the original filters, order and preferences", async () => {
  const storage = createInMemoryObjectStorageClient();
  let firstUpload: string | undefined;
  const harness = await createApiTestHarness({
    migrate: false,
    objectStorage: {
      ...storage,
      async uploadStream(request) {
        await storage.uploadStream(request);
        // 模拟对象已上传但调用方未收到成功确认，下一次尝试必须重新生成。
        if (!firstUpload) {
          firstUpload = request.key;
          throw new Error("Lost upload response");
        }
      },
    },
  });

  const { db, pool, exportsModule } = harness;
  try {
    await migrateTestDatabaseThrough(db, 21);
    const { superAdminUserId, rootDepartment } = await seedPreSoftDeleteSystem({
      db,
      pool,
      superAdmin: { password: "Admin123!" },
    });
    for (const username of ["legacy_a", "legacy_b"]) {
      await insertPreSoftDeleteUser(pool, {
        username,
        name: "=SUM(1,2)",
        email: username + "@example.test",
        password: "UnusedFixture123!",
        deptId: rootDepartment.id,
      });
    }
    const filters = { keyword: "legacy_", sortBy: "username", sortOrder: "desc" };
    const preferences = { locale: "en-US", timezone: "America/New_York" } as const;
    const legacy = await pool.query<{ id: string }>(
      `
      INSERT INTO sys_files(object_key, original_name, mime_type, size_bytes, biz_type, status, dept_id, created_by, expires_at)
      VALUES ('history.xlsx', 'history.xlsx', $1, 123, 'export_artifact', 'ready', $2, $3, NOW() + INTERVAL '1 day')
      RETURNING id`,
      [XLSX_MIME_TYPE, rootDepartment.id, superAdminUserId],
    );
    const fileId = Number(legacy.rows[0]!.id);
    await pool.query(
      `
      INSERT INTO sys_export_jobs (biz_type, file_name, query_params, preferences, status, total_rows, created_by, file_id)
      VALUES ('users', 'pending.xlsx', $1, $2, 'pending', 2, $3, NULL),
             ('users', 'retry.xlsx', $1, $2, 'processing', 2, $3, NULL),
             ('users', 'history.xlsx', $1, $2, 'completed', 1, $3, $4)`,
      [JSON.stringify(filters), JSON.stringify(preferences), superAdminUserId, fileId],
    );
    await migrateDatabase(db);
    await migrateDatabase(db);
    expect(storage.objects.size).toBe(0);
    const jobs = schema.sysExportJobs;
    const [pending, retry, history] = await db.select().from(jobs).orderBy(asc(jobs.id));
    for (const job of [pending, retry]) {
      expect(job?.queryParams).toEqual({
        filters,
        rows: { kind: "filtered" },
        columns: { kind: "standard" },
      });
      expect(job?.preferences).toEqual(preferences);
    }
    expect(history).toMatchObject({
      status: "completed",
      errorCode: null,
      errorMessage: null,
      fileId,
      queryParams: filters,
      totalRows: 1,
      fileName: "history.xlsx",
    });

    const queue = exportsModule.queue;
    await queue.enqueue({
      exportJobId: retry!.id,
      bizType: EXPORT_BIZ_TYPES.USERS,
      ...preferences,
    });
    const worker = exportsModule.startWorker({ concurrency: 1 });
    try {
      await worker.waitUntilReady();
      await waitForCondition(
        async () =>
          (await queue.getQueue().getJobState(exportQueueJobId(retry!.id))) === "completed" &&
          (await queue.getQueue().getJobState(exportQueueJobId(pending!.id))) === "completed",
        15_000,
      );
      expect(await db.$count(jobs, eq(jobs.status, "completed"))).toBe(3);
      const delivered = await queue.getQueue().getJob(exportQueueJobId(retry!.id));
      expect(delivered?.attemptsMade).toBe(2);
      expect(delivered?.data).toEqual({ exportJobId: retry!.id, bizType: "users", ...preferences });
      expect(storage.getStoredObject(firstUpload!)).toBeUndefined();
      expect(storage.objects.size).toBe(2);
      const admin = await harness.signIn("admin", "Admin123!");
      for (const job of [pending, retry]) {
        const download = await admin.request(`/api/exports/${job!.id}/download-url`);
        expect(download.status).toBe(200);
        const { downloadUrl } = (await download.json()) as { downloadUrl: string };
        const object = storage.getStoredObject(
          decodeURIComponent(new URL(downloadUrl).pathname.split("/").at(-1)!),
        );
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(object!.body as unknown as ArrayBuffer);
        const [sheet] = book.worksheets;
        expect(sheet?.name).toBe("Users");
        expect(sheet?.columnCount).toBe(8);
        expect(sheet?.rowCount).toBe(3);
        expect(sheet?.getCell("A2").text).toBe("legacy_b");
        expect(sheet?.getCell("A3").text).toBe("legacy_a");
        expect(sheet?.getCell("B2").text).toBe("'=SUM(1,2)");
        expect(sheet?.getCell("G2").text).toBe("Active");
      }
    } finally {
      await worker.close();
    }
  } finally {
    await harness.dispose();
  }
}, 60_000);
