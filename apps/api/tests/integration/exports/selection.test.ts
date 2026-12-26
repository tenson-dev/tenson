import { schema } from "@tenson/db";
import { REALTIME_EVENT_TYPES } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { storageExtensions } from "../../../src/lib/runtime/storage";
import { createConfigValues } from "../../../src/modules/configs/values";
import { executeExpiredExportsCleanup } from "../../../src/modules/exports/cleanup";
import { exportQueueJobId } from "../../../src/modules/exports/queue";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import {
  createFileStorageService,
  createS3ObjectStorageClient,
} from "../../../src/modules/storage";
import {
  changeSelectedOutput,
  duplicateAfterMultipartStarts,
  mismatches,
  observeExportStorage,
  seedSelectedUsers,
  selectionFilters,
  selectionIds,
} from "../../support/export-selection";
import {
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";
import { exportSelectedUsers, parseXlsxResponse } from "../../support/user-export";

describe("Synchronous selected User export", () => {
  let harness: ApiTestHarness;
  let session: TestSession;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
    await seedSelectedUsers(harness);
    session = await harness.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it.each(mismatches)("returns 409 before sending a workbook for %s output", async (mismatch) => {
    const source = changeSelectedOutput(harness, mismatch);
    try {
      const response = await exportSelectedUsers(session, selectionIds, selectionFilters);
      expect(response.status).toBe(409);
      expect(response.headers.get("Content-Disposition")).toBeNull();
      expect(await response.json()).toMatchObject({
        code: "CONFLICT",
        messageKey: "errors.exportSelectionChanged",
      });
      expect(await harness.db.$count(schema.sysExportJobs)).toBe(0);
    } finally {
      source.mockRestore();
    }
  });
});

describe("Selected Export Jobs", () => {
  let rustfs: RustFsTestContainer;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
  });

  afterAll(async () => {
    await rustfs?.stop();
  });

  async function accept(harness: ApiTestHarness, session: TestSession, ids = selectionIds) {
    const filters = { ...selectionFilters, status: "active" };
    const response = await exportSelectedUsers(session, ids, filters, {
      "Accept-Language": "en-US",
      "X-Timezone": "America/New_York",
    });
    expect(response.status).toBe(202);
    const { job } = (await response.json()) as { job: { id: number; status: string } };
    expect(job.status).toBe("pending");
    const [pending] = await harness.db
      .select()
      .from(schema.sysExportJobs)
      .where(eq(schema.sysExportJobs.id, job.id));
    expect(pending).toMatchObject({
      queryParams: { filters, rows: { kind: "selected", ids }, columns: { kind: "standard" } },
      preferences: { locale: "en-US", timezone: "America/New_York" },
    });
    return job.id;
  }

  async function waitForDelivery(
    harness: ApiTestHarness,
    id: number,
    locale = "en-US",
    timezone = "America/New_York",
  ) {
    const queue = harness.exportsModule.queue.getQueue();
    const key = exportQueueJobId(id);
    await waitForCondition(async () => (await queue.getJobState(key)) === "completed", 15_000);
    const delivered = await queue.getJob(key);
    expect(delivered?.data).toEqual({
      exportJobId: id,
      bizType: "users",
      locale,
      timezone,
    });
    return delivered?.attemptsMade;
  }

  it("keeps each Export Job's ordered page columns when another view is submitted before execution", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: rustfs.storage,
      syncExportMaxRows: 1,
    });
    try {
      await seedSelectedUsers(harness, 3);
      const session = await harness.signIn("admin", "Admin123!");
      const jobs = [];
      for (const view of [
        {
          rows: { kind: "selected", ids: ["private-0", "private-2"] },
          columns: { kind: "visible", ids: ["name", "username"] },
          headers: ["姓名", "用户名", "邮箱"],
          data: [
            ["User 2", "selected_2", "selected_2@example.test"],
            ["User 0", "selected_0", "selected_0@example.test"],
          ],
        },
        {
          rows: { kind: "filtered" },
          columns: { kind: "visible", ids: ["status", "name"] },
          headers: ["状态", "姓名"],
          data: [
            ["正常", "User 2"],
            ["正常", "User 1"],
            ["正常", "User 0"],
          ],
        },
      ]) {
        const response = await session.json("/api/users/export", "POST", {
          filters: selectionFilters,
          rows: view.rows,
          columns: view.columns,
        });
        expect(response.status).toBe(202);
        const { job } = (await response.json()) as { job: { id: number } };
        const [pending] = await harness.db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, job.id));
        expect(pending?.queryParams).toEqual({
          filters: selectionFilters,
          rows: view.rows,
          columns: view.columns,
        });
        jobs.push({ id: job.id, view });
      }
      await harness.exportsModule.startWorker({ concurrency: 1 }).waitUntilReady();
      for (const { id, view } of jobs) {
        await waitForDelivery(harness, id, "zh-CN", "Asia/Shanghai");
        const link = await session.request(`/api/exports/${id}/download-url`);
        expect(link.status).toBe(200);
        const { downloadUrl } = (await link.json()) as { downloadUrl: string };
        expect(await parseXlsxResponse(await fetch(downloadUrl))).toMatchObject({
          headers: view.headers,
          rows: view.data,
        });
      }
    } finally {
      await harness.dispose();
    }
  });

  it.each(mismatches)("does not publish or retry %s output from the Worker", async (mismatch) => {
    const { attempts, client } = observeExportStorage(createS3ObjectStorageClient(rustfs.config));
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: client,
      syncExportMaxRows: 1,
    });
    try {
      await seedSelectedUsers(harness);
      const session = await harness.signIn("admin", "Admin123!");
      const id = await accept(harness, session);
      const source = changeSelectedOutput(harness, mismatch);
      try {
        const worker = harness.exportsModule.startWorker({ concurrency: 1 });
        await worker.waitUntilReady();
        expect(await waitForDelivery(harness, id)).toBe(1);
      } finally {
        source.mockRestore();
      }
      const list = await session.request("/api/exports");
      expect(await list.json()).toMatchObject({
        activeCount: 0,
        items: [{ id, status: "failed", fileId: null, errorCode: "EXPORT_SELECTION_CHANGED" }],
      });
      expect((await session.request(`/api/exports/${id}/download`)).status).toBe(400);
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.uploaded).toBe(mismatch === "missing");
      expect(await client.headObject(attempts[0]!.key)).toEqual({ exists: false });
      expect(await harness.db.$count(schema.sysFiles)).toBe(0);
    } finally {
      await harness.dispose();
    }
  });

  it("aborts an in-progress RustFS multipart upload if a duplicate appears in a later batch", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      syncExportMaxRows: 1,
    });
    const multipart = duplicateAfterMultipartStarts(harness, rustfs.config);
    try {
      const ids = Array.from({ length: 256 }, (_, n) => "private-" + n);
      await seedSelectedUsers(harness, ids.length);
      const session = await harness.signIn("admin", "Admin123!");
      const id = await accept(harness, session, ids);
      await harness.exportsModule.startWorker({ concurrency: 1 }).waitUntilReady();
      expect(await waitForDelivery(harness, id)).toBe(1);
      expect(await multipart.list()).toBe(0);
      expect(await harness.db.$count(schema.sysFiles)).toBe(0);
      expect(await (await session.request("/api/exports")).json()).toMatchObject({
        items: [{ id, status: "failed", fileId: null, errorCode: "EXPORT_SELECTION_CHANGED" }],
      });
    } finally {
      multipart.close();
      await harness.dispose();
    }
  });

  it("keeps failed publication pending until cleanup, preserving the ready file from a technical retry", async () => {
    const { attempts, client, faults } = observeExportStorage(
      createS3ObjectStorageClient(rustfs.config),
    );
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: client,
      syncExportMaxRows: 1,
    });
    try {
      await seedSelectedUsers(harness);
      const session = await harness.signIn("admin", "Admin123!");
      const failed = await accept(harness, session);
      faults.rejectImmediateDeletion = true;
      const source = changeSelectedOutput(harness, "missing");
      try {
        await harness.exportsModule.startWorker({ concurrency: 1 }).waitUntilReady();
        expect(await waitForDelivery(harness, failed)).toBe(1);
      } finally {
        source.mockRestore();
      }

      faults.loseNextUploadResponse = true;
      const success = await accept(harness, session);
      expect(await waitForDelivery(harness, success)).toBe(2);
      expect(attempts).toHaveLength(3);
      const files = () => harness.db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id);
      const pending = await files();
      expect(pending.map((file) => file.status)).toEqual(["pending", "pending", "ready"]);
      for (const attempt of attempts) {
        expect((await client.headObject(attempt.key)).exists).toBe(true);
      }

      const settings = createSettingsReader(createConfigValues(harness.db, harness.redis));
      const result = await executeExpiredExportsCleanup({
        db: harness.db,
        fileStorage: createFileStorageService({
          extensions: storageExtensions,
          db: harness.db,
          storage: client,
          settings,
        }),
        settings,
        locale: "en-US",
        signal: new AbortController().signal,
        registerTimeoutSummary: () => {},
        now: new Date(Date.now() + 25 * 60 * 60 * 1000),
      });
      expect(result.updatedFileCount).toBe(2);
      expect((await files()).map((file) => file.status)).toEqual(["cleaned", "cleaned", "ready"]);
      for (const attempt of attempts.slice(0, 2)) {
        expect((await client.headObject(attempt.key)).exists).toBe(false);
      }
      expect((await session.request(`/api/exports/${failed}/download-url`)).status).toBe(400);
      const list = await session.request("/api/exports");
      expect(await list.json()).toMatchObject({
        items: [
          {
            id: success,
            status: "completed",
            fileId: pending[2]!.id,
            errorCode: null,
            errorMessage: null,
            totalRows: 10,
          },
          { id: failed, status: "failed", fileId: null, errorCode: "EXPORT_SELECTION_CHANGED" },
        ],
      });
      const link = await session.request(`/api/exports/${success}/download-url`);
      expect(link.status).toBe(200);
      const { downloadUrl } = (await link.json()) as { downloadUrl: string };
      const book = await parseXlsxResponse(await fetch(downloadUrl));
      expect(book.headers[0]).toBe("Username");
      expect(book.rows.map((row) => row[0])).toEqual(
        Array.from({ length: 10 }, (_, n) => "selected_" + (9 - n)),
      );
      const logs = await harness.db
        .select()
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, "system:user:export"));
      expect(logs).toHaveLength(2);
      for (const log of logs) {
        expect(log.payload).toMatchObject({
          after: { rows: "selected", columns: "standard", estimatedRows: 10 },
        });
        expect(JSON.stringify(log.payload)).not.toMatch(/private-|selected_|X-Amz-Signature/);
      }
    } finally {
      await harness.dispose();
    }
  });

  it("fails without a file, a retry or a completion notification if a User leaves the filter after HTTP 202", async () => {
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      syncExportMaxRows: 1,
    });
    try {
      await seedSelectedUsers(harness);
      const session = await harness.signIn("admin", "Admin123!");
      const stale = await exportSelectedUsers(
        session,
        [...selectionIds, "private-deleted"],
        selectionFilters,
      );
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        code: "CONFLICT",
        messageKey: "errors.exportSelectionChanged",
      });
      expect(await harness.db.$count(schema.sysExportJobs)).toBe(0);
      const id = await accept(harness, session);
      const audit = await harness.db
        .select({
          status: schema.sysAuditLogs.statusCode,
          payload: schema.sysAuditLogs.payload,
        })
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.action, "system:user:export"));
      expect(audit.map((entry) => entry.status).toSorted((a, b) => a - b)).toEqual([202, 409]);
      expect(audit.find(({ status }) => status === 409)?.payload).toEqual({
        meta: { bizType: "users", rows: "selected", columns: "standard", selectedCount: 11 },
      });
      for (const { payload } of audit) {
        expect(payload ?? {}).not.toHaveProperty("request");
        expect(JSON.stringify(payload)).not.toMatch(/private-|selected_|X-Amz-Signature/);
      }
      await harness.db
        .update(schema.sysUsers)
        .set({ banned: true })
        .where(eq(schema.sysUsers.id, selectionIds[0]!));
      const sse = await session.openSseStream();
      try {
        await sse.nextEvent(REALTIME_EVENT_TYPES.CONNECTED);
        const worker = harness.exportsModule.startWorker({ concurrency: 1 });
        await worker.waitUntilReady();
        expect(await waitForDelivery(harness, id)).toBe(1);
        const list = await session.request("/api/exports");
        expect(await list.json()).toMatchObject({
          activeCount: 0,
          items: [
            {
              id,
              status: "failed",
              fileId: null,
              errorCode: "EXPORT_SELECTION_CHANGED",
              errorMessage: expect.stringContaining("Select them again"),
            },
          ],
        });
        expect((await session.request(`/api/exports/${id}/download-url`)).status).toBe(400);
        expect(await harness.db.$count(schema.sysFiles)).toBe(0);
        await expect(sse.nextEvent(REALTIME_EVENT_TYPES.EXPORT_COMPLETED, 300)).rejects.toThrow(
          /Timed out/,
        );
      } finally {
        await sse.close();
      }
    } finally {
      await harness.dispose();
    }
  });
});
