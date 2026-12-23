import { schema } from "@tenson/db";
import { FILE_STATUSES } from "@tenson/shared";
import { exportMaxRowsSetting, storageMaxBytesSetting } from "@tenson/shared/settings";
import { eq, ne, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { uploadAttachment } from "../support/file-upload";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../support/rustfs";
import {
  exportFilteredUsers,
  exportSelectedUsers,
  parseXlsxResponse,
} from "../support/user-export";

let rustfs: RustFsTestContainer;
let h: ApiTestHarness;
let user: TestSession;

beforeAll(async () => {
  rustfs = await startRustFsTestContainer();
  // Intentionally omit `agent` (AI_ENABLED=false) to prove hard caps remain active without AI/metering.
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

async function updateLimits(values: Partial<Record<string, number>>) {
  const res = await user.json("/api/settings/limits", "PATCH", values);
  expect(res.status).toBe(200);
}

it("enforces System Settings export row hard caps on sync and async Export Jobs even when AI is disabled", async () => {
  expect((await user.request("/api/metering/quotas")).status).toBe(404);
  const adminId = h.seeded!.superAdminUserId;
  const create = (username: string) =>
    h.createUser({
      username,
      name: username,
      email: `${username}@example.test`,
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
  await create("cap_first");
  await create("cap_second");
  await create("cap_third");

  // Cap = 1: sync 1-row export succeeds, 3-row export is rejected before enqueueing.
  await updateLimits({ [exportMaxRowsSetting.key]: 1 });
  expect((await parseXlsxResponse(await exportSelectedUsers(user, [adminId]))).rows).toHaveLength(
    1,
  );
  const denied = await exportFilteredUsers(user, { keyword: "cap_" });
  expect(denied.status).toBe(400);
  expect(await denied.json()).toMatchObject({ messageKey: "errors.exportQuotaExceeded" });
  expect(await h.db.$count(schema.sysExportJobs)).toBe(0);

  // Raise cap to 3: 3-row async Export Job is accepted and succeeds.
  await updateLimits({ [exportMaxRowsSetting.key]: 3 });
  const accepted = await exportFilteredUsers(
    user,
    { keyword: "cap_" },
    { "Idempotency-Key": "cap-export-once" },
  );
  expect(accepted.status).toBe(202);
  const { job } = (await accepted.json()) as { job: { id: number; totalRows: number } };
  expect(job.totalRows).toBe(3);

  await h.exportsModule.startWorker().waitUntilReady();
  await expect
    .poll(
      async () => {
        const [row] = await h.db
          .select()
          .from(schema.sysExportJobs)
          .where(eq(schema.sysExportJobs.id, job.id));
        return row?.status;
      },
      { timeout: 15_000 },
    )
    .toBe("completed");
  const link = await user.request(`/api/exports/${job.id}/download-url`);
  const { downloadUrl } = (await link.json()) as { downloadUrl: string };
  expect((await parseXlsxResponse(await fetch(downloadUrl))).rows).toHaveLength(3);

  // Row growth beyond the configured cap between enqueue and worker execution fails before publication.
  const queue = h.exportsModule.queue.getQueue();
  await queue.pause();
  const growing = await exportFilteredUsers(user, { keyword: "cap_" });
  expect(growing.status).toBe(202);
  const { job: pending } = (await growing.json()) as { job: { id: number } };
  await create("cap_fourth");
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

  // Zero metering ledger rows were written.
  expect(await h.db.select().from(schema.usageEvents)).toHaveLength(0);
  await updateLimits({ [exportMaxRowsSetting.key]: 0 });
});

it("enforces System Settings storage capacity hard caps on presign/confirm and frees capacity only after confirmed purge", async () => {
  // Include any occupied storage already written by the preceding Export Job test.
  const [occupied] = await h.db
    .select({ used: sql<string>`coalesce(sum(${schema.sysFiles.sizeBytes}), 0)::text` })
    .from(schema.sysFiles)
    .where(ne(schema.sysFiles.status, FILE_STATUSES.CLEANED));
  const baseline = Number(occupied?.used ?? "0");
  await updateLimits({ [storageMaxBytesSetting.key]: baseline + 14 });
  const upload = (body: string) =>
    uploadAttachment(user, body, "cap.txt", { bizType: "standalone", confirm: false });
  const confirm = (id: number) => user.json(`/api/files/${id}/confirm`, "POST");

  const first = await upload("12345");
  const next = await upload("1234");
  const unconfirmed = await upload("12345");

  const concurrent = await Promise.all([confirm(first), confirm(first)]);
  expect(concurrent.map((response) => response.status)).toEqual([200, 200]);

  // The administrator can lower the cap after presign. Recheck the new limit
  // at confirmation without charging the same reservation twice.
  await updateLimits({ [storageMaxBytesSetting.key]: baseline + 5 });
  const denied = await confirm(next);
  expect(denied.status).toBe(400);
  expect(await denied.json()).toMatchObject({ messageKey: "errors.storageQuotaExceeded" });

  // Presign is also fast-failed when occupied storage already hits the cap.
  const presignDenied = await user.json("/api/files/presign-upload", "POST", {
    fileName: "over-cap.txt",
    mimeType: "text/plain",
    sizeBytes: 1,
    bizType: "standalone",
  });
  expect(presignDenied.status).toBe(400);
  expect(await presignDenied.json()).toMatchObject({ messageKey: "errors.storageQuotaExceeded" });

  expect((await user.json(`/api/files/${first}`, "DELETE")).status).toBe(202);
  const purge = () =>
    h.fileStorage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
  const deletion = vi
    .spyOn(h.objectStorage, "deleteObjects")
    .mockRejectedValueOnce(new Error("unavailable"));
  try {
    expect(await purge()).toMatchObject({ failedFileCount: 1, updatedFileCount: 0 });
    expect((await confirm(next)).status).toBe(400);
  } finally {
    deletion.mockRestore();
  }

  // Expire unconfirmed upload and purge both; capacity is freed only after physical cleanup succeeds.
  await h.db
    .update(schema.sysFiles)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.sysFiles.id, unconfirmed));
  expect(await purge()).toMatchObject({ updatedFileCount: 2 });
  const [cleaned] = await h.db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, first));
  expect(cleaned?.status).toBe("cleaned");
  expect(await h.objectStorage.headObject(cleaned!.objectKey)).toMatchObject({ exists: false });

  expect((await confirm(next)).status).toBe(200);
  expect(await h.db.select().from(schema.usageEvents)).toHaveLength(0);
  await updateLimits({ [storageMaxBytesSetting.key]: 0 });
});
