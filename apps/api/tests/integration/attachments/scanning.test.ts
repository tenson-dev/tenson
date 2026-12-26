import { text } from "node:stream/consumers";

import { schema } from "@tenson/db";
import type { ClientUploadFileBizType } from "@tenson/shared";
import { eq, sql } from "drizzle-orm";
import { expect } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { storageExtensions } from "../../../src/lib/runtime/storage";
import { createConfigValues } from "../../../src/modules/configs/values";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import {
  createFileStorageService,
  createS3ObjectStorageClient,
} from "../../../src/modules/storage";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment } from "../../support/file-upload";
import { createApiTestHarness, waitForCondition } from "../../support/harness";

it("isolates confirmed uploads until the Worker releases clean Files or quarantines a detection", async ({
  rustfs,
  onTestFinished,
}) => {
  const release = Promise.withResolvers<void>();
  const scanned: string[] = [];
  const retry = Promise.withResolvers<void>();
  const detection = Promise.withResolvers<void>();
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    fileScanner: {
      async scan(stream) {
        const sample = await text(stream);
        scanned.push(sample);
        if (sample === "temporary") {
          if (scanned.filter((value) => value === sample).length === 1)
            throw new Error("Scanner unavailable");
          await retry.promise;
        }
        await release.promise;
        if (sample === "flagged") {
          await detection.promise;
          return "infected";
        }
        return "clean";
      },
    },
  });
  onTestFinished(async () => {
    release.resolve();
    retry.resolve();
    detection.resolve();
    await harness.dispose();
  });
  const admin = await harness.signIn("admin", "Admin123!");
  const reserve = async (sample: string, bizType: ClientUploadFileBizType) => {
    const id = await uploadAttachment(admin, sample, sample + ".txt", { bizType, confirm: false });
    const path = `/api/files/${id}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const confirm = await admin.json(`${path}/confirm`, "POST");
      expect(confirm.status).toBe(200);
      expect(await confirm.json()).toMatchObject({ id, status: "pending_scan" });
    }
    return { id, path };
  };
  const stale = await reserve("stale", "standalone");
  const original = await reserve("original", "standalone");
  const temporary = await reserve("temporary", "general_attachment");
  const flagged = await reserve("flagged", "general_attachment");
  // Start the Worker after confirmation to exercise dispatch from committed reservations.
  await harness.startWorkers(
    parseWorkerEnv({
      DATABASE_URL: harness.databaseUrl,
      REDIS_URL: harness.redisUri,
    }),
    { enableExports: false },
  );
  await waitForCondition(() => scanned.includes("stale"), 5000);
  const save = (id: number) =>
    admin.json(records, "POST", { recordNo: "DOC-" + id, supplements: [id] });
  for (const { id, path } of [original, temporary, flagged]) {
    const waiting = await admin.request(path + "/upload-status");
    expect(waiting.status).toBe(200);
    expect(await waiting.json()).toMatchObject({ id, status: "pending_scan" });
    expect((await admin.request(path)).status).toBe(404);
    expect((await admin.request(path + "/download-url")).status).toBe(409);
    expect((await admin.request(path + "/preview-url")).status).toBe(409);
    expect((await save(id)).status).toBe(400);
  }
  // Expire the File after the Worker starts publishing, while it is waiting on the row lock.
  await harness.db.transaction(async (tx) => {
    await tx
      .select({ id: schema.sysFiles.id })
      .from(schema.sysFiles)
      .where(eq(schema.sysFiles.id, stale.id))
      .for("update");
    release.resolve();
    await waitForCondition(async () => {
      const result = await tx.execute(sql`select 1 from pg_stat_activity
          where datname = current_database() and pg_backend_pid() = any(pg_blocking_pids(pid))`);
      return result.rows.length > 0;
    }, 5000);
    await tx
      .update(schema.sysFiles)
      .set({ expiresAt: sql`clock_timestamp()` })
      .where(eq(schema.sysFiles.id, stale.id));
  });
  const status = async (id: number) => {
    const [file] = await harness.db
      .select()
      .from(schema.sysFiles)
      .where(eq(schema.sysFiles.id, id));
    return file!;
  };
  await waitForCondition(() => scanned.includes("flagged"), 5000);
  await harness.db
    .update(schema.sysFiles)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.sysFiles.id, flagged.id));
  detection.resolve();
  await waitForCondition(async () => (await status(flagged.id)).status === "quarantined", 8000);
  // The first attempt failed. An in-flight retry still grants no file access.
  await waitForCondition(() => scanned.filter((value) => value === "temporary").length === 2, 8000);
  expect((await status(stale.id)).status).toBe("pending_scan");
  expect((await admin.request(temporary.path + "/download-url")).status).toBe(409);
  expect((await save(temporary.id)).status).toBe(400);
  retry.resolve();
  for (const { id, path } of [original, temporary]) {
    await waitForCondition(async () => (await status(id)).status === "ready", 5000);
    expect(await (await admin.request(path + "/upload-status")).json()).toMatchObject({
      id,
      status: "ready",
    });
    expect((await admin.request(path + "/download-url")).status).toBe(200);
    if (id === original.id) {
      expect((await status(id)).expiresAt).toBeNull();
      expect((await admin.request(path + "/preview-url")).status).toBe(200);
    } else {
      expect((await status(id)).expiresAt).toBeInstanceOf(Date);
    }
    expect((await save(id)).status).toBe(201);
  }
  const blocked = await admin.request(flagged.path + "/upload-status");
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ messageKey: "errors.uploadQuarantined" });
  expect((await admin.json(flagged.path + "/confirm", "POST")).status).toBe(409);
  expect((await admin.request(flagged.path + "/download-url")).status).toBe(404);
  expect((await save(flagged.id)).status).toBe(400);
  const audit = await harness.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.action, "system:file:quarantine"));
  expect(audit).toMatchObject([{ payload: { after: { id: flagged.id, status: "quarantined" } } }]);
  expect(JSON.stringify(audit)).not.toContain("flagged");
  const storage = createFileStorageService({
    extensions: storageExtensions,
    db: harness.db,
    storage: rustfs.storage,
    settings: createSettingsReader(createConfigValues(harness.db, harness.redis)),
  });
  expect(
    await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
  ).toMatchObject({
    updatedFileCount: 2,
    failedFileCount: 0,
  });
  expect((await status(stale.id)).status).toBe("cleaned");
  expect((await status(flagged.id)).status).toBe("cleaned");
  expect(scanned.filter((sample) => sample === "original")).toHaveLength(1);
});
