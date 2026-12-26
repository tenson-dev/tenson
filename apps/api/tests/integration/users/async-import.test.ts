import { createDb, createDbPool, createFieldCryptoKeyRing, schema } from "@tenson/db";
import {
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  IMPORT_JOB_STATUSES,
  type ImportJobAccepted,
  type ImportJobStatusDto,
  REALTIME_EVENT_TYPES,
  XLSX_MIME_TYPE,
} from "@tenson/shared";
import { passwordMinLengthSetting } from "@tenson/shared/settings";
import { eq, like } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it } from "vitest";

import { createBackgroundRuntime } from "../../../src/lib/runtime/background-runtime";
import { productionExcel } from "../../../src/lib/runtime/excel-modules";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_FIELD_ENCRYPTION_KEY,
  waitForCondition,
} from "../../support/harness";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";

async function buildUsersWorkbookForm(
  rows: Array<[string, string, string, string, string, string]>,
  options?: { mode?: "auto" | "sync" | "async"; fileName?: string },
): Promise<FormData> {
  const book = new ExcelJS.Workbook();
  book
    .addWorksheet("users")
    .addRows([["username", "name", "email", "password", "phone", "dept"], ...rows]);
  const bytes = new Uint8Array(await book.xlsx.writeBuffer());
  const form = new FormData();
  form.append(
    "file",
    new File([bytes], options?.fileName ?? "batch-users.xlsx", { type: XLSX_MIME_TYPE }),
  );
  if (options?.mode) {
    form.append("mode", options.mode);
  }
  return form;
}

describe("Async streaming BullMQ Excel import pipeline", () => {
  let harness: ApiTestHarness;

  afterEach(async () => {
    await harness?.dispose();
  });

  it("streams large imports through BullMQ in bounded chunks, notifies progress/completion via SSE, and cleans up source files", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
      // Low threshold so normal test workbooks trigger automatic async streaming without mode=async.
      asyncImportThresholdBytes: 1_024,
    });

    const deptId = String(harness.seeded!.rootDepartment.id);
    const admin = await harness.signIn("admin", "Admin123!");

    const { id: otherUserId } = await harness.createUser({
      username: "other_importer",
      name: "Other Importer",
      email: "other_importer@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
    });
    await harness.db.insert(schema.sysUserRoles).values({
      userId: otherUserId,
      roleId: harness.seeded!.superAdminRole.id,
    });
    const other = await harness.signIn("other_importer", "Password123!");

    const sse = await admin.openSseStream();
    const worker = harness.importsModule.startWorker({ concurrency: 1, batchSize: 2 });
    try {
      await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await worker.waitUntilReady();

      const rows = Array.from(
        { length: 5 },
        (_, idx): [string, string, string, string, string, string] => [
          `async_user_${idx + 1}`,
          `异步用户${idx + 1}`,
          `async_user_${idx + 1}@example.test`,
          "AsyncPass123!",
          `+861380013800${idx}`,
          deptId,
        ],
      );

      const res = await admin.request("/api/users/import", {
        method: "POST",
        body: await buildUsersWorkbookForm(rows),
      });
      expect(res.status).toBe(202);
      const accepted = (await res.json()) as ImportJobAccepted;
      expect(accepted).toMatchObject({
        module: "users",
        status: IMPORT_JOB_STATUSES.PENDING,
        fileName: "batch-users.xlsx",
        policy: "error",
      });

      // Another User cannot inspect the importer's async job status.
      const forbiddenRes = await other.request(`/api/users/import/jobs/${accepted.jobId}`);
      expect(forbiddenRes.status).toBe(403);

      // Collect SSE progress and completion events.
      const progressPhases = new Set<string>();
      let completedEvent: Extract<
        Awaited<ReturnType<typeof sse.nextRealtimeEvent>>,
        { type: typeof REALTIME_EVENT_TYPES.IMPORT_COMPLETED }
      > | null = null;

      for (let i = 0; i < 20; i += 1) {
        const chunk = await sse.nextChunk(10_000);
        if (chunk.event === REALTIME_EVENT_TYPES.IMPORT_PROGRESS && chunk.data) {
          const parsed = JSON.parse(chunk.data) as { jobId: number; phase: string };
          if (parsed.jobId === accepted.jobId) {
            progressPhases.add(parsed.phase);
          }
        } else if (chunk.event === REALTIME_EVENT_TYPES.IMPORT_COMPLETED && chunk.data) {
          const parsed = JSON.parse(chunk.data) as {
            jobId: number;
            status: string;
            totalRows: number;
            createdCount: number;
            importedCount: number;
          };
          if (parsed.jobId === accepted.jobId) {
            completedEvent = {
              type: REALTIME_EVENT_TYPES.IMPORT_COMPLETED,
              payload: parsed as never,
            };
            break;
          }
        }
      }

      expect(progressPhases.has("validating")).toBe(true);
      expect(progressPhases.has("committing")).toBe(true);
      expect(completedEvent?.payload).toMatchObject({
        jobId: accepted.jobId,
        module: "users",
        status: "completed",
        totalRows: 5,
        createdCount: 5,
        importedCount: 5,
        errorCount: 0,
        errorReportFileId: null,
      });

      const statusRes = await admin.request(`/api/users/import/jobs/${accepted.jobId}`);
      expect(statusRes.status).toBe(200);
      const statusDto = (await statusRes.json()) as ImportJobStatusDto;
      expect(statusDto).toMatchObject({
        jobId: accepted.jobId,
        status: IMPORT_JOB_STATUSES.COMPLETED,
        totalRows: 5,
        processedRows: 5,
        createdCount: 5,
        importedCount: 5,
      });

      expect(await (await admin.request("/api/users/import/jobs?pageSize=1")).json()).toMatchObject(
        {
          items: [{ jobId: accepted.jobId, status: "completed", createdCount: 5 }],
          total: 1,
          pageSize: 1,
        },
      );
      expect(await (await other.request("/api/users/import/jobs")).json()).toMatchObject({
        items: [],
        total: 0,
      });

      // Verify all 5 Users were persisted in PostgreSQL.
      const createdUsers = await harness.db
        .select({ username: schema.sysUsers.username })
        .from(schema.sysUsers)
        .where(like(schema.sysUsers.username, "async_user_%"));
      expect(createdUsers).toHaveLength(5);

      // Source cleanup runs after the terminal SSE event and removes the temporary workbook.
      await waitForCondition(async () => {
        const [sourceFile] = await harness.db
          .select({ status: schema.sysFiles.status })
          .from(schema.sysFiles)
          .where(eq(schema.sysFiles.bizType, FILE_BIZ_TYPES.IMPORT_SOURCE));
        return sourceFile?.status === FILE_STATUSES.CLEANED;
      });
      expect(storage.objects.size).toBe(0);
    } finally {
      await worker.close();
      await sse.close();
    }
  }, 30_000);

  it("commits zero rows on validation failure, uploads an Import Error Report, and notifies via SSE", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
    });

    const deptId = String(harness.seeded!.rootDepartment.id);
    const admin = await harness.signIn("admin", "Admin123!");
    const sse = await admin.openSseStream();
    const worker = harness.importsModule.startWorker({ concurrency: 1, batchSize: 2 });

    try {
      await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await worker.waitUntilReady();

      const res = await admin.request("/api/users/import", {
        method: "POST",
        body: await buildUsersWorkbookForm(
          [
            ["valid_batch_1", "Valid One", "valid1@example.test", "ValidPass123!", "", deptId],
            ["admin", "Duplicate Admin", "dup@example.test", "ValidPass123!", "", deptId],
            ["valid_batch_2", "Valid Two", "valid2@example.test", "ValidPass123!", "", deptId],
          ],
          { mode: "async", fileName: "invalid-batch.xlsx" },
        ),
      });
      expect(res.status).toBe(202);
      const accepted = (await res.json()) as ImportJobAccepted;

      const completed = await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.IMPORT_COMPLETED, 10_000);
      expect(completed.payload).toMatchObject({
        jobId: accepted.jobId,
        module: "users",
        status: "validation_failed",
        totalRows: 3,
        failedRowCount: 1,
        errorCount: 1,
        importedCount: 0,
      });
      expect(completed.payload.errorReportFileId).toBeGreaterThan(0);

      // Zero users from the invalid batch may be committed.
      const leaked = await harness.db
        .select({ username: schema.sysUsers.username })
        .from(schema.sysUsers)
        .where(like(schema.sysUsers.username, "valid_batch_%"));
      expect(leaked).toHaveLength(0);

      // Job status endpoint returns inline errors and errorReportFileId.
      await waitForCondition(async () => {
        const statusRes = await admin.request(`/api/users/import/jobs/${accepted.jobId}`);
        const dto = (await statusRes.json()) as ImportJobStatusDto;
        return dto.status === IMPORT_JOB_STATUSES.VALIDATION_FAILED;
      }, 5_000);

      const statusRes = await admin.request(`/api/users/import/jobs/${accepted.jobId}`);
      const statusDto = (await statusRes.json()) as ImportJobStatusDto;
      expect(statusDto.errors).toHaveLength(1);
      expect(statusDto.errors[0]?.rowNumber).toBe(3);
      expect(statusDto.errorReportFileId).toBe(completed.payload.errorReportFileId);

      // Importer can download the generated Import Error Report via the controlled module route.
      const downloadRes = await admin.request(
        `/api/users/import/error-reports/${completed.payload.errorReportFileId}/download-url`,
      );
      expect(downloadRes.status).toBe(200);
      expect(await downloadRes.json()).toMatchObject({ downloadUrl: expect.any(String) });
    } finally {
      await worker.close();
      await sse.close();
    }
  }, 30_000);

  it("rolls back all earlier chunks atomically on concurrent conflict and keeps GET status and SSE counts at zero", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
    });

    const deptId = String(harness.seeded!.rootDepartment.id);
    const admin = await harness.signIn("admin", "Admin123!");
    const sse = await admin.openSseStream();
    // Concurrency=2 + batchSize=2 forces each 3-row workbook to commit in 2 chunks while racing
    // on the 3rd row's duplicate username.
    const worker = harness.importsModule.startWorker({ concurrency: 2, batchSize: 2 });

    try {
      await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await worker.waitUntilReady();

      const [formA, formB] = await Promise.all([
        buildUsersWorkbookForm(
          [
            ["race_a_1", "Race A1", "race_a_1@example.test", "ValidPass123!", "", deptId],
            ["race_a_2", "Race A2", "race_a_2@example.test", "ValidPass123!", "", deptId],
            ["race_shared", "Shared A", "race_shared_a@example.test", "ValidPass123!", "", deptId],
          ],
          { mode: "async", fileName: "race-a.xlsx" },
        ),
        buildUsersWorkbookForm(
          [
            ["race_b_1", "Race B1", "race_b_1@example.test", "ValidPass123!", "", deptId],
            ["race_b_2", "Race B2", "race_b_2@example.test", "ValidPass123!", "", deptId],
            ["race_shared", "Shared B", "race_shared_b@example.test", "ValidPass123!", "", deptId],
          ],
          { mode: "async", fileName: "race-b.xlsx" },
        ),
      ]);

      const [resA, resB] = await Promise.all([
        admin.request("/api/users/import", { method: "POST", body: formA }),
        admin.request("/api/users/import", { method: "POST", body: formB }),
      ]);
      expect(resA.status).toBe(202);
      expect(resB.status).toBe(202);
      const jobA = (await resA.json()) as ImportJobAccepted;
      const jobB = (await resB.json()) as ImportJobAccepted;

      const sseEvents = [
        await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.IMPORT_COMPLETED, 15_000),
        await sse.nextRealtimeEvent(REALTIME_EVENT_TYPES.IMPORT_COMPLETED, 15_000),
      ];

      await waitForCondition(async () => {
        const [a, b] = await Promise.all([
          admin.request(`/api/users/import/jobs/${jobA.jobId}`).then((r) => r.json()),
          admin.request(`/api/users/import/jobs/${jobB.jobId}`).then((r) => r.json()),
        ]);
        const terminal = new Set<string>([
          IMPORT_JOB_STATUSES.COMPLETED,
          IMPORT_JOB_STATUSES.VALIDATION_FAILED,
          IMPORT_JOB_STATUSES.FAILED,
        ]);
        return (
          terminal.has((a as ImportJobStatusDto).status) &&
          terminal.has((b as ImportJobStatusDto).status)
        );
      }, 10_000);

      const statusA = (await (
        await admin.request(`/api/users/import/jobs/${jobA.jobId}`)
      ).json()) as ImportJobStatusDto;
      const statusB = (await (
        await admin.request(`/api/users/import/jobs/${jobB.jobId}`)
      ).json()) as ImportJobStatusDto;

      const statuses = [statusA, statusB];
      const succeeded = statuses.find((s) => s.status === IMPORT_JOB_STATUSES.COMPLETED);
      const failed = statuses.find((s) => s.status !== IMPORT_JOB_STATUSES.COMPLETED);
      expect(succeeded).toBeDefined();
      expect(failed).toBeDefined();
      expect(succeeded?.createdCount).toBe(3);
      expect(failed?.totalRows).toBe(3);
      expect(failed?.createdCount).toBe(0);
      expect(failed?.importedCount).toBe(0);

      const failedSse = sseEvents.find((ev) => ev.payload.jobId === failed?.jobId);
      expect(failedSse?.payload).toMatchObject({
        totalRows: 3,
        createdCount: 0,
        importedCount: 0,
      });

      // Exactly 3 users exist in PostgreSQL (all from the winning workbook; ZERO partial rows from the losing workbook).
      const prefix = succeeded?.jobId === jobA.jobId ? "race_b_%" : "race_a_%";
      const leaked = await harness.db
        .select({ username: schema.sysUsers.username })
        .from(schema.sysUsers)
        .where(like(schema.sysUsers.username, prefix));
      expect(leaked).toHaveLength(0);
    } finally {
      await worker.close();
      await sse.close();
    }
  }, 30_000);

  it("streams chunked multipart uploads incrementally without buffering and completes on a single-connection worker pool (DB_WORKER_POOL_MAX=1)", async () => {
    const storage = createInMemoryObjectStorageClient();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: storage,
      asyncImportThresholdBytes: 1_024,
    });

    const deptId = String(harness.seeded!.rootDepartment.id);
    const admin = await harness.signIn("admin", "Admin123!");

    // Build a standard ExcelJS workbook (> 1 KiB) and stream it as a chunked multipart body
    // with no Content-Length header, pausing after the first chunk to prove the server reads
    // chunks incrementally rather than buffering the entire request in bodyLimit middleware.
    const book = new ExcelJS.Workbook();
    book.addWorksheet("users").addRows([
      ["username", "name", "email", "password", "phone", "dept"],
      ["pool1_u1", "Pool1 U1", "pool1_u1@example.test", "ValidPass123!", "", deptId],
      ["pool1_u2", "Pool1 U2", "pool1_u2@example.test", "ValidPass123!", "", deptId],
      ["pool1_u3", "Pool1 U3", "pool1_u3@example.test", "ValidPass123!", "", deptId],
    ]);
    const xlsxBytes = Buffer.from(await book.xlsx.writeBuffer());
    const boundary = "chunked-stream-boundary";
    const partHeader = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="pool1.xlsx"\r\nContent-Type: ${XLSX_MIME_TYPE}\r\n\r\n`,
    );
    const partFooter = Buffer.from(`\r\n--${boundary}--\r\n`);
    const fullPayload = Buffer.concat([partHeader, xlsxBytes, partFooter]);
    const splitPoint = Math.min(2_048, fullPayload.length - 1);

    const firstChunkConsumed = Promise.withResolvers<void>();
    const releaseSecondChunk = Promise.withResolvers<void>();
    let pullCount = 0;

    const chunkedBody = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(new Uint8Array(fullPayload.subarray(0, splitPoint)));
          return;
        }
        if (pullCount === 2) {
          firstChunkConsumed.resolve();
          await releaseSecondChunk.promise;
          controller.enqueue(new Uint8Array(fullPayload.subarray(splitPoint)));
          return;
        }
        controller.close();
      },
    });

    // Dedicated standalone worker runtime with DB pool max=1 (DB_WORKER_POOL_MAX=1).
    const workerPool = createDbPool(harness.databaseUrl, { max: 1 });
    const workerDb = createDb(workerPool);
    const workerRuntime = createBackgroundRuntime({
      db: workerDb,
      redis: harness.redis,
      fieldCryptoKeyRing: createFieldCryptoKeyRing({ primaryKeyHex: TEST_FIELD_ENCRYPTION_KEY }),
      objectStorage: storage,
      excel: productionExcel,
    });
    const worker = workerRuntime.importsModule.startWorker({ concurrency: 1, batchSize: 2 });

    try {
      await worker.waitUntilReady();

      const uploadPromise = admin.request("/api/users/import", {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: chunkedBody,
        duplex: "half",
      });

      // The route must begin reading the first chunk immediately without waiting for EOF.
      await Promise.race([
        firstChunkConsumed.promise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error("Server buffered chunked upload before reading")),
            3_000,
          ),
        ),
      ]);
      releaseSecondChunk.resolve();

      const uploadRes = await uploadPromise;
      expect(uploadRes.status).toBe(202);
      const accepted = (await uploadRes.json()) as ImportJobAccepted;

      await waitForCondition(async () => {
        const res = await admin.request(`/api/users/import/jobs/${accepted.jobId}`);
        const dto = (await res.json()) as ImportJobStatusDto;
        return dto.status === IMPORT_JOB_STATUSES.COMPLETED;
      }, 10_000);

      const finalStatus = (await (
        await admin.request(`/api/users/import/jobs/${accepted.jobId}`)
      ).json()) as ImportJobStatusDto;
      expect(finalStatus).toMatchObject({
        status: IMPORT_JOB_STATUSES.COMPLETED,
        totalRows: 3,
        createdCount: 3,
        importedCount: 3,
      });

      const created = await harness.db
        .select({ username: schema.sysUsers.username })
        .from(schema.sysUsers)
        .where(like(schema.sysUsers.username, "pool1_u%"));
      expect(created).toHaveLength(3);

      // Verify DB_WORKER_POOL_MAX=1 also survives a settings cache invalidation right before/during
      // commit (reloading password policy via outerTx without deadlocking on the 1-connection pool).
      const secRes = await admin.json("/api/settings/security", "PATCH", {
        [passwordMinLengthSetting.key]: 9,
      });
      expect(secRes.status).toBe(200);

      const form2 = await buildUsersWorkbookForm(
        [
          ["pool1_s1", "Pool1 S1", "pool1_s1@example.test", "ValidPass123!", "", deptId],
          ["pool1_s2", "Pool1 S2", "pool1_s2@example.test", "ValidPass123!", "", deptId],
          ["pool1_s3", "Pool1 S3", "pool1_s3@example.test", "ValidPass123!", "", deptId],
        ],
        { mode: "async", fileName: "pool1-after-settings.xlsx" },
      );
      const res2 = await admin.request("/api/users/import", { method: "POST", body: form2 });
      expect(res2.status).toBe(202);
      const accepted2 = (await res2.json()) as ImportJobAccepted;

      await waitForCondition(async () => {
        const res = await admin.request(`/api/users/import/jobs/${accepted2.jobId}`);
        const dto = (await res.json()) as ImportJobStatusDto;
        return dto.status === IMPORT_JOB_STATUSES.COMPLETED;
      }, 10_000);

      // Verify a chunked upload with Idempotency-Key enforces the 256 KiB ceiling during streaming
      // without waiting for EOF or buffering the full body.
      const hangAfterLimit = Promise.withResolvers<void>();
      let idemPulls = 0;
      const oversizedIdemStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          idemPulls += 1;
          if (idemPulls === 1) {
            controller.enqueue(new Uint8Array(270 * 1024));
            return;
          }
          await hangAfterLimit.promise;
          controller.close();
        },
      });
      try {
        const idemRes = await admin.request("/api/users/import", {
          method: "POST",
          headers: {
            "content-type": `multipart/form-data; boundary=${boundary}`,
            "idempotency-key": "chunked-import-limit-check",
          },
          body: oversizedIdemStream,
          duplex: "half",
        });
        expect(idemRes.status).toBe(400);
        expect(await idemRes.json()).toMatchObject({
          code: "VALIDATION_ERROR",
          messageKey: "errors.idempotencyBodyTooLarge",
        });
      } finally {
        hangAfterLimit.resolve();
      }
    } finally {
      releaseSecondChunk.resolve();
      await worker.close();
      await workerRuntime.close();
      await workerPool.end();
    }
  }, 30_000);
});
