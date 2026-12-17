import { schema } from "@workspace/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { exportQueueJobId } from "../../src/modules/exports/queue";
import { rollupUsage } from "../../src/modules/metering/rollup";
import { uploadAttachment } from "../support/file-upload";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";
import { createInMemoryObjectStorageClient } from "../support/in-memory-object-storage";
import { type RustFsTestContainer, startRustFsTestContainer } from "../support/rustfs";
import {
  exportFilteredUsers,
  exportSelectedUsers,
  parseXlsxResponse,
} from "../support/user-export";

let rustfs: RustFsTestContainer;
let h: ApiTestHarness;
let user: TestSession;
const quotaPath = "/api/metering/quotas";

beforeAll(async () => {
  rustfs = await startRustFsTestContainer();
  h = await createApiTestHarness({
    seed: true,
    objectStorage: rustfs.storage,
    syncExportMaxRows: 1,
  });
  user = await h.signIn("admin", "Admin123!");
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }), {
    enableExports: false,
  });
}, 120_000);
afterAll(async () => {
  await h?.dispose();
  await rustfs?.stop();
});

async function quota(metricCode: string, period: string, limit: number) {
  const created = await user.json(quotaPath, "POST", {
    scopeType: "dept",
    scopeId: String(h.seeded!.rootDepartment.id),
    metricCode,
    period,
    limit,
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { id: number }).id;
}

async function quantities(metric: string, db = h.db) {
  const events = await db
    .select()
    .from(schema.usageEvents)
    .where(eq(schema.usageEvents.metricCode, metric));
  return events.map((event) => event.quantity).sort((a, b) => Number(a - b));
}

it("reserves rows before dispatch, settles the actual workbook once and refunds unused rows", async () => {
  const id = await quota("export.rows", "month", 1);
  const adminId = h.seeded!.superAdminUserId;
  const sync = () => exportSelectedUsers(user, [adminId]);
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);
  const denied = await sync();
  expect(denied.status).toBe(402);
  expect(await denied.json()).toMatchObject({ messageKey: "errors.exportQuotaExceeded" });
  const create = (username: string) =>
    h.createUser({
      username,
      name: username,
      email: `${username}@example.test`,
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
  await create("quota_first");
  await create("quota_second");
  const third = await create("quota_third");
  const dispatch = () => exportFilteredUsers(user, { keyword: "quota_" });
  expect((await dispatch()).status).toBe(402);
  expect(await h.db.$count(schema.sysExportJobs)).toBe(0);
  expect((await user.json(`${quotaPath}/${id}`, "PATCH", { limit: 4 })).status).toBe(200);
  const acceptOnce = () =>
    exportFilteredUsers(user, { keyword: "quota_" }, { "Idempotency-Key": "reserve-export-once" });
  const accepted = await acceptOnce();
  expect(accepted.status).toBe(202);
  const { job } = (await accepted.json()) as { job: { id: number; totalRows: number } };
  expect(job.totalRows).toBe(3);
  expect(await (await acceptOnce()).json()).toMatchObject({ job: { id: job.id } });
  expect(await h.db.$count(schema.sysExportJobs)).toBe(1);
  expect((await sync()).status).toBe(402);
  await expect.poll(() => quantities("export.rows")).toEqual([1n]);
  await h.db
    .update(schema.sysUsers)
    .set({ username: "removed", name: "removed", email: "removed@example.test" })
    .where(eq(schema.sysUsers.id, third.id));
  await h.exportsModule.startWorker().waitUntilReady();
  await expect.poll(() => quantities("export.rows"), { timeout: 15_000 }).toEqual([1n, 2n]);
  const link = await user.request(`/api/exports/${job.id}/download-url`);
  const { downloadUrl } = (await link.json()) as { downloadUrl: string };
  expect((await parseXlsxResponse(await fetch(downloadUrl))).rows).toHaveLength(2);
  const window = await quota("export.rows", "minute", 1);
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);
  await user.json(`${quotaPath}/${id}`, "PATCH", { limit: 10 });
  const retry = () =>
    exportSelectedUsers(user, [adminId], {}, { "Idempotency-Key": "export-after-window" });
  const limited = await retry();
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
  await expect.poll(() => quantities("export.rows")).toEqual([1n, 1n, 2n]);
  await user.json(`${quotaPath}/${window}`, "DELETE");
  expect((await parseXlsxResponse(await retry())).rows).toHaveLength(1);
  await expect.poll(() => quantities("export.rows")).toEqual([1n, 1n, 1n, 2n]);

  // Growth beyond the remaining two rows must roll back publication and release the estimate.
  await user.json(`${quotaPath}/${id}`, "PATCH", { limit: 7 });
  const queue = h.exportsModule.queue.getQueue();
  await queue.pause();
  const growing = await dispatch();
  expect(growing.status).toBe(202);
  const { job: pending } = (await growing.json()) as { job: { id: number } };
  await create("quota_added");
  await queue.resume();
  await expect
    .poll(
      async () => {
        const [row] = await h.db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, pending.id));
        return row;
      },
      { timeout: 15_000 },
    )
    .toMatchObject({ status: "failed", fileId: null });
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);
  await expect.poll(() => quantities("export.rows")).toEqual([1n, 1n, 1n, 1n, 2n]);
});

it("refunds a failed Export Job once and charges one manual retry despite duplicate delivery", async ({
  onTestFinished,
}) => {
  const storage = createInMemoryObjectStorageClient({ bucket: "retry-rows" });
  const app = await createApiTestHarness({
    seed: true,
    objectStorage: storage,
    syncExportMaxRows: 1,
  });
  onTestFinished(() => app.dispose());
  const admin = await app.signIn("admin", "Admin123!");
  const adminId = app.seeded!.superAdminUserId;
  const other = await app.createUser({
    username: "retry",
    name: "Retry",
    email: "retry@example.test",
    password: "Password123!",
    deptId: app.seeded!.rootDepartment.id,
  });
  const policy = await admin.json(quotaPath, "POST", {
    scopeType: "global",
    scopeId: "*",
    metricCode: "export.rows",
    period: "month",
    limit: 3,
  });
  expect(policy.status).toBe(201);
  const { id } = (await policy.json()) as { id: number };
  await app.metering!.startWorker().waitUntilReady();
  const sync = () => exportSelectedUsers(admin, [adminId]);
  // Keep one row spent so a double refund is observable even with a zero floor.
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);
  const response = await exportSelectedUsers(admin, [adminId, other.id]);
  expect(response.status).toBe(202);
  const { job } = (await response.json()) as { job: { id: number } };
  expect((await sync()).status).toBe(402);
  const queue = app.exportsModule.queue.getQueue();
  const jobId = exportQueueJobId(job.id);
  const state = () => queue.getJobState(jobId);
  const outage = vi
    .spyOn(storage, "uploadStream")
    .mockRejectedValue(new Error("Storage unavailable"));
  await app.exportsModule.startWorker().waitUntilReady();
  await expect.poll(state, { timeout: 15_000 }).toBe("failed");
  outage.mockRestore();
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);

  // Five available rows cover the two sync exports, the retry, and exactly one more row.
  expect((await admin.json(`${quotaPath}/${id}`, "PATCH", { limit: 5 })).status).toBe(200);
  const delivery = (await queue.getJob(jobId))!;
  await delivery.retry();
  await expect.poll(state, { timeout: 15_000 }).toBe("completed");
  expect((await admin.request(`/api/exports/${job.id}/download-url`)).status).toBe(200);
  await delivery.retry("completed");
  await expect.poll(state, { timeout: 15_000 }).toBe("completed");
  expect((await parseXlsxResponse(await sync())).rows).toHaveLength(1);
  expect((await sync()).status).toBe(402);
  await expect.poll(() => quantities("export.rows", app.db)).toEqual([1n, 1n, 1n, 2n]);
});

it("charges confirmation once, retains Pending Cleanup on S3 failure and credits only confirmed removals", async () => {
  await quota("storage.bytes", "month", 5);
  const upload = (body: string) =>
    uploadAttachment(user, body, "quota.txt", { bizType: "standalone", confirm: false });
  const confirm = (id: number) => user.json(`/api/files/${id}/confirm`, "POST");
  const first = await upload("12345");
  const next = await upload("1234");
  const unconfirmed = await upload("12345");
  const concurrent = await Promise.all([confirm(first), confirm(first)]);
  expect(concurrent.map((response) => response.status)).toEqual([200, 200]);
  const denied = await confirm(next);
  expect(denied.status).toBe(402);
  expect(await denied.json()).toMatchObject({ messageKey: "errors.storageQuotaExceeded" });
  await expect.poll(() => quantities("storage.bytes")).toEqual([5n]);
  expect((await user.json(`/api/files/${first}`, "DELETE")).status).toBe(202);
  const purge = () =>
    h.fileStorage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
  const deletion = vi
    .spyOn(h.objectStorage, "deleteObjects")
    .mockRejectedValueOnce(new Error("unavailable"));
  try {
    expect(await purge()).toMatchObject({ failedFileCount: 1, updatedFileCount: 0 });
    expect((await confirm(next)).status).toBe(402);
    expect(await quantities("storage.bytes")).toEqual([5n]);
  } finally {
    deletion.mockRestore();
  }
  // Retiring a never-confirmed upload cannot mint a storage credit.
  await h.db
    .update(schema.sysFiles)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.sysFiles.id, unconfirmed));
  expect(await purge()).toMatchObject({ updatedFileCount: 2 });
  expect(await purge()).toMatchObject({ updatedFileCount: 0 });
  const [cleaned] = await h.db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, first));
  expect(cleaned?.status).toBe("cleaned");
  expect(await h.objectStorage.headObject(cleaned!.objectKey)).toMatchObject({ exists: false });
  expect((await confirm(next)).status).toBe(200);
  await expect.poll(() => quantities("storage.bytes")).toEqual([-5n, 4n, 5n]);
  await rollupUsage(h.db, new AbortController().signal);
  const usage = await user.request("/api/metering/usage?metricCode=storage.bytes");
  expect(await usage.json()).toMatchObject({
    quantity: "4",
    items: [
      {
        deptId: h.seeded!.rootDepartment.id,
        quantity: "4",
        daily: { [new Date().toISOString().slice(0, 10)]: "4" },
      },
    ],
  });
});
