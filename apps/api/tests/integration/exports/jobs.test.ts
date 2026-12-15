import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import { encryptField, computeBlindIndex, schema } from "@workspace/db";
import {
  DATA_SCOPES,
  EXPORT_JOB_STATUSES,
  FILE_BIZ_TYPES,
  PERMISSIONS,
  REALTIME_EVENT_TYPES,
} from "@workspace/shared";
import { desc, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { exportQueueJobId } from "../../../src/modules/exports/queue";
import { prepareUserInsert } from "../../../src/modules/sessions/credentials";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";
import {
  exportFilteredUsers,
  exportSelectedUsers,
  parseXlsxResponse,
} from "../../support/user-export";

async function streamParseXlsxStats(body: ReadableStream<Uint8Array>): Promise<{
  headers: string[];
  sheetName: string;
  dataRowCount: number;
  sampleRows: string[][];
  hasPlaintextPhone: boolean;
  hasMaskedPhone: boolean;
  seenStatuses: Set<string>;
}> {
  const nodeStream = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(nodeStream, {
    entries: "emit",
    sharedStrings: "cache",
    worksheets: "emit",
  });

  let headers: string[] = [];
  let sheetName = "";
  let dataRowCount = 0;
  const sampleRows: string[][] = [];
  let hasPlaintextPhone = false;
  let hasMaskedPhone = false;
  const seenStatuses = new Set<string>();

  for await (const worksheet of reader) {
    if ("name" in worksheet && typeof worksheet.name === "string") sheetName = worksheet.name;
    for await (const row of worksheet) {
      const rawValues = row.values;
      const cells: string[] = [];
      if (Array.isArray(rawValues)) {
        for (let col = 1; col < rawValues.length; col += 1) {
          const val = rawValues[col];
          if (val === null || val === undefined) {
            cells.push("");
          } else if (
            typeof val === "string" ||
            typeof val === "number" ||
            typeof val === "boolean"
          ) {
            cells.push(String(val));
          } else if (val instanceof Date) {
            cells.push(val.toISOString());
          } else {
            cells.push(JSON.stringify(val));
          }
        }
      }

      if (row.number === 1) {
        headers = cells;
        continue;
      }

      dataRowCount += 1;
      if (sampleRows.length < 5) {
        sampleRows.push(cells);
      }
      const phone = cells[3] ?? "";
      const status = cells[6] ?? "";
      if (phone.includes("13812345678")) {
        hasPlaintextPhone = true;
      }
      if (phone === "138****5678") {
        hasMaskedPhone = true;
      }
      if (status) {
        seenStatuses.add(status);
      }
    }
    break;
  }

  return {
    headers,
    sheetName,
    dataRowCount,
    sampleRows,
    hasPlaintextPhone,
    hasMaskedPhone,
    seenStatuses,
  };
}

describe("Spec 08-03 — Async Export Jobs (>5,000 rows), BullMQ Worker, SSE push, and Owner Isolation", () => {
  let rustfs: RustFsTestContainer;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
  }, 120_000);

  afterAll(async () => {
    await rustfs?.stop();
  });

  it("streams 20,000 Users asynchronously to RustFS with bounded memory, pushes SSE within 2s, surfaces export-jobs in Bull Board, and enforces owner-only download", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
    });

    let worker: ReturnType<typeof harness.exportsModule.startWorker> | undefined;
    try {
      const adminSession = await harness.signIn("admin", "Admin123!");
      const rootDeptId = harness.seeded!.rootDepartment.id;

      // Create a second non-owner User to verify strict SSE and download isolation
      const viewerRoleRes = await adminSession.json("/api/roles", "POST", {
        code: "export_observer",
        name: "导出观察员",
        dataScope: DATA_SCOPES.ALL,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      });
      expect(viewerRoleRes.status).toBe(201);
      const viewerRole = (await viewerRoleRes.json()) as { id: number };

      const otherUserRes = await adminSession.json("/api/users", "POST", {
        username: "export_other_user",
        name: "旁观用户",
        email: "export_other@example.com",
        password: "Password123!",
        deptId: rootDeptId,
        roleIds: [viewerRole.id],
      });
      expect(otherUserRes.status).toBe(201);
      const otherSession = await harness.signIn("export_other_user", "Password123!");

      // Bulk-insert 20,000 synthetic Users in PostgreSQL with encrypted phone & mixed active/disabled states
      const bulkPrefix = `bulk_${randomUUID().slice(0, 6)}`;
      const phoneHash = computeBlindIndex("13812345678", harness.fieldCryptoKeyRing, "user.phone");
      const encryptedPhones = Array.from({ length: 20_000 }, (_, index) => {
        const row = index + 1;
        return row % 2
          ? null
          : encryptField("13812345678", harness.fieldCryptoKeyRing, {
              table: "sys_users",
              column: "phone_encrypted",
              recordId: `${bulkPrefix}_${row}`,
            });
      });

      const { passwordHash } = await prepareUserInsert({
        id: bulkPrefix,
        username: bulkPrefix,
        name: "Bulk fixture User",
        email: `${bulkPrefix}@example.test`,
        password: "UnusedBulkFixture123!",
      });
      await harness.pool.query(
        `INSERT INTO sys_users (
             id, name, email, username, password_hash,
             phone_encrypted, phone_hash, dept_id, banned, created_by, created_at, updated_at
           )
           SELECT
             $1 || '_' || g::text,
             '批量用户_' || g::text,
             $1 || '_' || g::text || '@bulk.example.com',
             $1 || '_' || g::text,
             $6,
             encrypted,
             CASE WHEN g % 2 = 0 THEN $3 ELSE NULL END,
             $4,
             (g % 10 = 0),
             $5,
             NOW() - (g * INTERVAL '1 second'),
             NOW()
           FROM unnest($2::text[]) WITH ORDINALITY AS phones(encrypted, g)`,
        [
          bulkPrefix,
          encryptedPhones,
          phoneHash,
          rootDeptId,
          harness.seeded!.superAdminUserId,
          passwordHash,
        ],
      );

      const expectedTotalRows = await harness.db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.sysUsers);
      const totalUserCount = expectedTotalRows[0]?.count ?? 0;
      expect(totalUserCount).toBeGreaterThanOrEqual(20_002);

      await harness.db
        .update(schema.sysUsers)
        .set({ createdAt: new Date("2030-01-01T02:03:04Z") })
        .where(eq(schema.sysUsers.id, harness.seeded!.superAdminUserId));

      // Open authenticated SSE streams for both admin (initiator) and otherUser
      const adminSse = await adminSession.openSseStream();
      const otherSse = await otherSession.openSseStream();

      try {
        await adminSse.nextEvent(REALTIME_EVENT_TYPES.CONNECTED, 5_000);
        await otherSse.nextEvent(REALTIME_EVENT_TYPES.CONNECTED, 5_000);

        const heapBefore = process.memoryUsage().heapUsed;

        // Trigger export (> 5,000 rows -> 202 Accepted)
        const exportRes = await exportFilteredUsers(
          adminSession,
          { sortBy: "createdAt", sortOrder: "desc" },
          { "Accept-Language": "ja-JP", "X-Timezone": "America/New_York" },
        );
        expect(exportRes.status).toBe(202);
        const accepted = (await exportRes.json()) as {
          mode: string;
          job: {
            id: number;
            status: string;
            totalRows: number;
            fileName: string;
          };
        };
        expect(accepted.mode).toBe("async");
        expect(accepted.job.status).toBe(EXPORT_JOB_STATUSES.PENDING);
        expect(accepted.job.totalRows).toBe(totalUserCount);
        expect(accepted.job.fileName).toMatch(/^ユーザー一覧_\d{8}_\d{6}\.xlsx$/u);

        const changedPreferences = await adminSession.json("/api/me/preferences", "PATCH", {
          locale: "en-US",
          timezone: "UTC",
        });
        expect(changedPreferences.status).toBe(200);
        worker = harness.exportsModule.startWorker();
        await worker.waitUntilReady();

        // Wait for target User SSE notification
        const sseEvent = await adminSse.nextRealtimeEvent(
          REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
          60_000,
        );
        const receivedAtMs = Date.now();
        const ssePayload = sseEvent.payload;
        expect(ssePayload.jobId).toBe(String(accepted.job.id));
        expect(ssePayload.fileName).toBe(accepted.job.fileName);
        expect(ssePayload.downloadUrl).toBe(`/api/exports/${accepted.job.id}/download`);
        expect(ssePayload.downloadUrl).not.toContain("X-Amz-Signature");

        // Confirm otherUser never received admin's private export notification
        await expect(
          otherSse.nextEvent(REALTIME_EVENT_TYPES.EXPORT_COMPLETED, 300),
        ).rejects.toThrow();

        const completedAtMs = Date.parse(ssePayload.completedAt);
        expect(receivedAtMs - completedAtMs).toBeLessThan(2_000);

        const heapAfter = process.memoryUsage().heapUsed;
        const heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024);
        expect(heapDeltaMb).toBeLessThan(250);

        // Verify Bull Board auto-discovers export-jobs queue for Super Admin
        const boardQueuesRes = await adminSession.request("/api/monitor/queues/api/queues");
        expect(boardQueuesRes.status).toBe(200);
        const boardQueuesBody = (await boardQueuesRes.json()) as {
          queues: Array<{ name: string }>;
        };
        expect(boardQueuesBody.queues.some((q) => q.name === "export-jobs")).toBe(true);

        // Verify GET /api/exports for owner lists completed job with accurate totalRows & expiry
        const myExportsRes = await adminSession.request("/api/exports?page=1&pageSize=10");
        expect(myExportsRes.status).toBe(200);
        const myExports = (await myExportsRes.json()) as {
          items: Array<{
            id: number;
            status: string;
            totalRows: number;
            fileId: number | null;
            expiresAt: string | null;
          }>;
          total: number;
        };
        expect(myExports.total).toBe(1);
        expect(myExports.items[0]?.id).toBe(accepted.job.id);
        expect(myExports.items[0]?.status).toBe(EXPORT_JOB_STATUSES.COMPLETED);
        expect(myExports.items[0]?.totalRows).toBe(totalUserCount);
        expect(myExports.items[0]?.fileId).not.toBeNull();
        expect(myExports.items[0]?.expiresAt).not.toBeNull();

        // Verify cross-User isolation: otherUser sees 0 exports and gets 403 on download endpoints
        const otherExportsRes = await otherSession.request("/api/exports?page=1&pageSize=10");
        expect(otherExportsRes.status).toBe(200);
        const otherExports = (await otherExportsRes.json()) as { items: unknown[]; total: number };
        expect(otherExports.total).toBe(0);
        expect(otherExports.items).toHaveLength(0);

        const otherDownloadUrlRes = await otherSession.request(
          `/api/exports/${accepted.job.id}/download-url`,
        );
        expect(otherDownloadUrlRes.status).toBe(403);

        const otherRedirectRes = await otherSession.request(
          `/api/exports/${accepted.job.id}/download`,
        );
        expect(otherRedirectRes.status).toBe(403);

        // Verify owner controlled download redirect -> presigned RustFS GET -> stream-parse 20,000+ rows
        const downloadRedirectRes = await adminSession.request(ssePayload.downloadUrl);
        expect(downloadRedirectRes.status).toBe(302);
        expect(downloadRedirectRes.headers.get("cache-control")).toBe("no-store");
        const presignedUrl = downloadRedirectRes.headers.get("location");
        expect(presignedUrl).toBeTruthy();

        const s3Res = await fetch(presignedUrl!);
        expect(s3Res.status).toBe(200);
        expect(s3Res.body).not.toBeNull();

        const xlsxStats = await streamParseXlsxStats(s3Res.body!);
        expect(xlsxStats.sheetName).toBe("ユーザー一覧");
        expect(xlsxStats.headers).toEqual([
          "ユーザー名",
          "氏名",
          "メールアドレス",
          "電話番号",
          "所属部署",
          "ロール",
          "ステータス",
          "作成日時",
        ]);
        expect(xlsxStats.sampleRows[0]?.[0]).toBe("admin");
        expect(xlsxStats.sampleRows[0]?.[7]).toBe("2029/12/31 21:03:04");
        expect(xlsxStats.dataRowCount).toBe(totalUserCount);
        expect(xlsxStats.hasMaskedPhone).toBe(true);
        expect(xlsxStats.hasPlaintextPhone).toBe(false);
        expect(xlsxStats.seenStatuses.has("有効")).toBe(true);
        expect(xlsxStats.seenStatuses.has("無効")).toBe(true);

        // Verify Audit Log recorded async export enqueue and controlled download
        const auditLogs = await harness.db
          .select({
            action: schema.sysAuditLogs.action,
            statusCode: schema.sysAuditLogs.statusCode,
          })
          .from(schema.sysAuditLogs)
          .where(eq(schema.sysAuditLogs.userId, harness.seeded!.superAdminUserId))
          .orderBy(desc(schema.sysAuditLogs.id));
        expect(
          auditLogs.some((log) => log.action === "system:user:export" && log.statusCode === 202),
        ).toBe(true);
        expect(
          auditLogs.some(
            (log) => log.action === "system:export:download" && log.statusCode === 302,
          ),
        ).toBe(true);
      } finally {
        await adminSse.close();
        await otherSse.close();
      }
    } finally {
      await worker?.close();
      await harness.dispose();
    }
  }, 120_000);

  it("exports exactly 5,000 selected or filtered Users and queues 5,001 filtered Users at the default threshold", async () => {
    const harness = await createApiTestHarness({ seed: true, objectStorage: rustfs.storage });
    try {
      const admin = await harness.signIn("admin", "Admin123!");
      const { rootDepartment } = harness.seeded!;
      const { passwordHash } = await prepareUserInsert({
        id: "threshold",
        username: "threshold",
        name: "Threshold",
        email: "threshold@example.test",
        password: "UnusedFixture123!",
      });
      await harness.pool.query(
        `
        INSERT INTO sys_users (id, name, email, username, password_hash, dept_id, banned)
        SELECT 'threshold_' || n, 'User ' || n, 'threshold_' || n || '@example.test',
               'threshold_' || n, $1, $2, n > 5000
        FROM generate_series(1, 5001) n`,
        [passwordHash, rootDepartment.id],
      );
      const filters = { keyword: "threshold_", sortBy: "username", sortOrder: "asc" };
      const ids = Array.from({ length: 5000 }, (_, i) => "threshold_" + (i + 1));
      const selected = await exportSelectedUsers(admin, ids.toReversed(), filters);
      expect(selected.status).toBe(200);
      expect(selected.headers.get("x-export-total-rows")).toBe("5000");
      const workbook = await parseXlsxResponse(selected);
      expect(workbook.rows.map((row) => row[0])).toEqual(ids.toSorted());
      const sync = await exportFilteredUsers(admin, { ...filters, status: "active" });
      expect(sync.status).toBe(200);
      expect(sync.headers.get("x-export-total-rows")).toBe("5000");
      expect((await streamParseXlsxStats(sync.body!)).dataRowCount).toBe(5000);
      const accepted = await exportFilteredUsers(admin, filters);
      expect(accepted.status).toBe(202);
      expect(await accepted.json()).toMatchObject({ job: { totalRows: 5001, status: "pending" } });
      const jobs = await harness.db.select().from(schema.sysExportJobs);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.queryParams).toEqual({
        filters,
        rows: { kind: "filtered" },
        columns: { kind: "standard" },
      });
    } finally {
      await harness.dispose();
    }
  }, 60_000);

  it("exports the narrower Data Scope at execution with the same rows as a synchronous request and the original Locale and Time Zone", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 2,
    });
    try {
      const admin = await harness.signIn("admin", "Admin123!");
      const dept = await admin.json("/api/departments", "POST", {
        name: "导出部",
        parentId: harness.seeded!.rootDepartment.id,
        sortOrder: 10,
      });
      expect(dept.status).toBe(201);
      const { id: deptId } = (await dept.json()) as { id: number };
      const role = await admin.json("/api/roles", "POST", {
        code: "export_scope",
        name: "导出员",
        dataScope: DATA_SCOPES.ALL,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_EXPORT],
      });
      expect(role.status).toBe(201);
      const { id: roleId } = (await role.json()) as { id: number };
      const selected: string[] = [];
      for (const username of ["scope_a", "scope_b", "scope_outside"]) {
        const created = await admin.json("/api/users", "POST", {
          username,
          name: username === "scope_a" ? "=SUM(1,2)" : "Other",
          email: username + "@example.test",
          password: "Password123!",
          roleIds: [roleId],
          deptId: username === "scope_outside" ? harness.seeded!.rootDepartment.id : deptId,
        });
        expect(created.status).toBe(201);
        selected.push(((await created.json()) as { id: string }).id);
      }
      await harness.pool.query(
        `UPDATE sys_users SET created_at = '2026-03-09T03:59:59Z' WHERE username LIKE 'scope%'`,
      );
      const exporter = await harness.signIn("scope_a", "Password123!");
      const filters = {
        keyword: "scope_",
        sortBy: "username",
        sortOrder: "asc",
        startAt: "2026-03-08T05:00:00.000Z",
        endBefore: "2026-03-09T04:00:00.000Z",
      };
      const headers = { "Accept-Language": "en-US", "X-Timezone": "America/New_York" };
      const accepted = await exportFilteredUsers(exporter, filters, headers);
      expect(accepted.status).toBe(202);
      const { job } = (await accepted.json()) as { job: { id: number; totalRows: number } };
      expect(job.totalRows).toBe(3);
      const selection = await exportSelectedUsers(exporter, selected, filters, headers);
      expect(selection.status).toBe(202);
      const { job: selectedJob } = (await selection.json()) as { job: { id: number } };
      expect(
        (await admin.json(`/api/roles/${roleId}`, "PATCH", { dataScope: DATA_SCOPES.DEPT })).status,
      ).toBe(200);
      expect(
        (
          await exporter.json("/api/me/preferences", "PATCH", {
            locale: "ja-JP",
            timezone: "Asia/Tokyo",
          })
        ).status,
      ).toBe(200);
      const sync = await exportFilteredUsers(exporter, filters, headers);
      expect(sync.status).toBe(200);
      const expected = await parseXlsxResponse(sync);
      expect(expected.rows.map((row) => row[0])).toEqual(["scope_a", "scope_b"]);
      expect(expected.rows[0]?.[1]).toBe("'=SUM(1,2)");
      expect(expected.rows[0]?.[6]).toBe("Active");
      expect(expected.rows[0]?.[7]).toBe("03/08/2026, 23:59:59");

      // 第二个 HTTP 宿主只调低阈值。关闭宿主后，独立的 Worker 仍能读取完全相同的请求。
      const lowerThreshold = createAppWithRuntime({
        db: harness.db,
        pool: harness.pool,
        redis: harness.redis,
        fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
        authSecret: TEST_SECRET,
        appUrl: TEST_BASE_URL,
        objectStorage: rustfs.storage,
        syncExportMaxRows: 1,
      });
      let sameRowsJobId: number;
      try {
        const second = createTestSession(lowerThreshold.app);
        const sameRows = await exportFilteredUsers(second, filters, {
          ...headers,
          cookie: exporter.cookie,
        });
        expect(sameRows.status).toBe(202);
        const payload = (await sameRows.json()) as { job: { id: number; totalRows: number } };
        expect(payload.job.totalRows).toBe(2);
        sameRowsJobId = payload.job.id;
      } finally {
        await lowerThreshold.close();
      }

      const worker = harness.exportsModule.startWorker();
      await worker.waitUntilReady();
      for (const id of [job.id, sameRowsJobId]) {
        await waitForCondition(
          async () =>
            (await harness.exportsModule.queue.getQueue().getJobState(exportQueueJobId(id))) ===
            "completed",
          15_000,
        );
        const link = await exporter.request(`/api/exports/${id}/download-url`);
        expect(link.status).toBe(200);
        const { downloadUrl } = (await link.json()) as { downloadUrl: string };
        expect(await parseXlsxResponse(await fetch(downloadUrl))).toEqual(expected);
      }
      await waitForCondition(
        async () =>
          (await harness.exportsModule.queue
            .getQueue()
            .getJobState(exportQueueJobId(selectedJob.id))) === "completed",
        15_000,
      );
      const list = await exporter.request("/api/exports");
      expect(await list.json()).toMatchObject({
        items: [
          {
            id: sameRowsJobId,
            status: "completed",
            totalRows: 2,
            errorCode: null,
            errorMessage: null,
          },
          {
            id: selectedJob.id,
            status: "failed",
            fileId: null,
            errorCode: "EXPORT_SELECTION_CHANGED",
          },
          { id: job.id, status: "completed", totalRows: 2, errorCode: null, errorMessage: null },
        ],
      });
    } finally {
      await harness.dispose();
    }
  }, 60_000);

  it("reconciles failed deliveries and atomically publishes only the successful artifact", async () => {
    const storage = createInMemoryObjectStorageClient({ bucket: "export-lifecycle" });
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
      syncExportMaxRows: 1,
    });
    const admin = await harness.signIn("admin", "Admin123!");
    await harness.createUser({
      username: "export_fixture",
      name: "Export fixture",
      email: "export_fixture@example.com",
      password: "Password123!",
    });

    async function acceptExport() {
      const response = await exportFilteredUsers(
        admin,
        {},
        { "Accept-Language": "ja-JP", "X-Timezone": "America/New_York" },
      );
      expect(response.status).toBe(202);
      return ((await response.json()) as { job: { id: number } }).job.id;
    }

    async function readJob(id: number) {
      const [row] = await harness.db
        .select()
        .from(schema.sysExportJobs)
        .where(eq(schema.sysExportJobs.id, id));
      return row;
    }

    const queue = harness.exportsModule.queue.getQueue();
    try {
      const first = await acceptExport();
      expect(await queue.getJobState(exportQueueJobId(first))).toBe("unknown");
      expect(await readJob(first)).toMatchObject({
        status: EXPORT_JOB_STATUSES.PENDING,
        preferences: { locale: "ja-JP", timezone: "America/New_York" },
      });
      await harness.db.execute(sql`
        CREATE FUNCTION block_export_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.status = 'failed' THEN RAISE EXCEPTION 'Simulated terminal write outage'; END IF;
          RETURN NEW;
        END $$
      `);
      await harness.db.execute(sql`
        CREATE TRIGGER block_export_failure BEFORE UPDATE ON sys_export_jobs
        FOR EACH ROW EXECUTE FUNCTION block_export_failure()
      `);
      const registry = vi.spyOn(harness.exportsModule.registry, "get").mockImplementation(() => {
        throw new Error("Simulated early attempt error");
      });
      const worker = harness.exportsModule.startWorker({ concurrency: 1 });
      try {
        await worker.waitUntilReady();
        await waitForCondition(
          async () => (await queue.getJobState(exportQueueJobId(first))) === "failed",
          12_000,
        );
        expect(await readJob(first)).toMatchObject({
          status: EXPORT_JOB_STATUSES.PROCESSING,
          fileId: null,
        });
        await harness.db.execute(sql`DROP TRIGGER block_export_failure ON sys_export_jobs`);
        await waitForCondition(
          async () => (await readJob(first))?.status === EXPORT_JOB_STATUSES.FAILED,
          8000,
        );
        expect(await (await admin.request("/api/exports")).json()).toMatchObject({
          activeCount: 0,
          syncExportMaxRows: 1,
        });
      } finally {
        registry.mockRestore();
        await worker.close();
      }

      await harness.db.execute(sql`CREATE SEQUENCE export_completion_attempts`);
      await harness.db.execute(sql`
        CREATE FUNCTION fail_first_export_completion() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.status = 'completed' AND nextval('export_completion_attempts') = 1 THEN
            RAISE EXCEPTION 'Simulated failure linking the streamed file';
          END IF;
          RETURN NEW;
        END $$
      `);
      await harness.db.execute(sql`
        CREATE TRIGGER fail_first_export_completion BEFORE UPDATE ON sys_export_jobs
        FOR EACH ROW EXECUTE FUNCTION fail_first_export_completion()
      `);
      const second = await acceptExport();
      const retryWorker = harness.exportsModule.startWorker({ concurrency: 1 });
      try {
        await retryWorker.waitUntilReady();
        await waitForCondition(
          // 数据库先发布文件，队列稍后才更新本次尝试的计数。
          async () => (await queue.getJobState(exportQueueJobId(second))) === "completed",
          12_000,
        );
        expect((await queue.getJob(exportQueueJobId(second)))?.attemptsMade).toBe(2);
        const completed = await readJob(second);
        expect(completed?.status).toBe(EXPORT_JOB_STATUSES.COMPLETED);
        const files = await harness.db
          .select()
          .from(schema.sysFiles)
          .where(eq(schema.sysFiles.bizType, FILE_BIZ_TYPES.EXPORT_ARTIFACT));
        expect(files).toHaveLength(1);
        expect(files[0]?.id).toBe(completed?.fileId);
        const download = await admin.request(`/api/exports/${second}/download-url`);
        expect(download.status).toBe(200);
        expect(await download.json()).toMatchObject({ fileId: completed?.fileId });
      } finally {
        await retryWorker.close();
      }
    } finally {
      await harness.dispose();
    }
  });

  it("fails a queued Export Job when the requesting User's Department has been disabled", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 1,
    });
    try {
      const admin = await harness.signIn("admin", "Admin123!");
      const deptId = harness.seeded!.rootDepartment.id;
      await harness.createUser({
        username: "other_exporter",
        name: "Other",
        email: "other@example.test",
        password: "Fixture123!",
        deptId,
      });
      const accepted = await exportFilteredUsers(admin);
      expect(accepted.status).toBe(202);
      await harness.db
        .update(schema.sysDepartments)
        .set({ status: "disabled" })
        .where(eq(schema.sysDepartments.id, deptId));
      const worker = harness.exportsModule.startWorker();
      await worker.waitUntilReady();
      await waitForCondition(async () => {
        const [row] = await harness.db
          .select({ status: schema.sysExportJobs.status })
          .from(schema.sysExportJobs);
        return row?.status === "failed" || row?.status === "completed";
      }, 15_000);
      expect(await (await admin.request("/api/exports")).json()).toMatchObject({
        items: [{ status: "failed", fileId: null, errorMessage: expect.stringContaining("部门") }],
      });
      expect(await harness.db.$count(schema.sysFiles)).toBe(0);
    } finally {
      await harness.dispose();
    }
  });

  it("re-validates fresh Authorization Snapshot and account status in Worker, failing queued exports if Permission is revoked or User is banned", async () => {
    const harness: ApiTestHarness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 1,
    });

    try {
      const adminSession = await harness.signIn("admin", "Admin123!");
      const rootDeptId = harness.seeded!.rootDepartment.id;

      const deptRes = await adminSession.json("/api/departments", "POST", {
        parentId: rootDeptId,
        name: "风控复核部",
        code: "export_revocation_dept",
        sortOrder: 20,
      });
      expect(deptRes.status).toBe(201);
      const dept = (await deptRes.json()) as { id: number };

      // Create two dedicated Roles (one for Permission revocation test, one for Ban test)
      const revokeRoleRes = await adminSession.json("/api/roles", "POST", {
        code: "temp_exporter_role",
        name: "临时导出角色",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_EXPORT],
      });
      expect(revokeRoleRes.status).toBe(201);
      const revokeRole = (await revokeRoleRes.json()) as { id: number };

      const banRoleRes = await adminSession.json("/api/roles", "POST", {
        code: "ban_exporter_role",
        name: "待停用导出角色",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_EXPORT],
      });
      expect(banRoleRes.status).toBe(201);
      const banRole = (await banRoleRes.json()) as { id: number };

      // Create 2 users in dept (> syncExportMaxRows = 1)
      const revokedUserRes = await adminSession.json("/api/users", "POST", {
        username: "queued_revoked_user",
        name: "待回收权限员",
        email: "queued_revoked@example.com",
        password: "Password123!",
        deptId: dept.id,
        roleIds: [revokeRole.id],
      });
      expect(revokedUserRes.status).toBe(201);

      const bannedUserRes = await adminSession.json("/api/users", "POST", {
        username: "queued_banned_user",
        name: "待停用导出员",
        email: "queued_banned@example.com",
        password: "Password123!",
        deptId: dept.id,
        roleIds: [banRole.id],
      });
      expect(bannedUserRes.status).toBe(201);
      const bannedUser = (await bannedUserRes.json()) as { id: string };

      // Enqueue both exports BEFORE starting Worker
      const revokedSession = await harness.signIn("queued_revoked_user", "Password123!");
      const bannedSession = await harness.signIn("queued_banned_user", "Password123!");

      const job1Res = await exportFilteredUsers(revokedSession);
      expect(job1Res.status).toBe(202);
      const job1 = ((await job1Res.json()) as { job: { id: number } }).job;

      const job2Res = await exportFilteredUsers(bannedSession);
      expect(job2Res.status).toBe(202);
      const job2 = ((await job2Res.json()) as { job: { id: number } }).job;

      // While both jobs are queued:
      // 1) Revoke `system:user:export` from `revokeRole`
      const updateRoleRes = await adminSession.json(`/api/roles/${revokeRole.id}`, "PATCH", {
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      });
      expect(updateRoleRes.status).toBe(200);

      // 2) Ban `bannedUser`
      const banUserRes = await adminSession.json(`/api/users/${bannedUser.id}/status`, "POST", {
        banned: true,
        banReason: "安全审计停用",
      });
      expect(banUserRes.status).toBe(200);

      // Start Worker now and wait for both queued jobs to fail without generating files
      const worker = harness.exportsModule.startWorker();
      try {
        await worker.waitUntilReady();

        await waitForCondition(async () => {
          const rows = await harness.db
            .select({
              id: schema.sysExportJobs.id,
              status: schema.sysExportJobs.status,
            })
            .from(schema.sysExportJobs);
          const row1 = rows.find((r) => r.id === job1.id);
          const row2 = rows.find((r) => r.id === job2.id);
          return (
            row1?.status === EXPORT_JOB_STATUSES.FAILED &&
            row2?.status === EXPORT_JOB_STATUSES.FAILED
          );
        }, 15_000);

        const [finalJob1] = await harness.db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, job1.id));
        expect(finalJob1?.status).toBe(EXPORT_JOB_STATUSES.FAILED);
        expect(finalJob1?.errorCode).toBeNull();
        expect(finalJob1?.fileId).toBeNull();
        expect(finalJob1?.errorMessage).toContain("导出权限已撤销");

        const [finalJob2] = await harness.db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, job2.id));
        expect(finalJob2?.status).toBe(EXPORT_JOB_STATUSES.FAILED);
        expect(finalJob2?.errorCode).toBeNull();
        expect(finalJob2?.fileId).toBeNull();
        expect(finalJob2?.errorMessage).toContain("已停用");

        // Verify zero sys_files rows were created for either rejected job
        const files = await harness.db.select({ id: schema.sysFiles.id }).from(schema.sysFiles);
        expect(files).toHaveLength(0);
      } finally {
        await worker.close();
      }
    } finally {
      await harness.dispose();
    }
  }, 120_000);
});
