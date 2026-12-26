import { schema } from "@tenson/db";
import { eq } from "drizzle-orm";
import { describe, expect, vi } from "vitest";

import { withTimeout } from "../../../src/lib/async-utils";
import { logger } from "../../../src/lib/infra/observability";
import { storageExtensions } from "../../../src/lib/runtime/storage";
import { createConfigValues } from "../../../src/modules/configs/values";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import {
  createFileStorageService,
  createS3ObjectStorageClient,
  type FileDownloadUrlResponseDto,
} from "../../../src/modules/storage";
import { attachmentTest as it, records } from "../../support/attachments";
import { uploadAttachment as upload } from "../../support/file-upload";

describe("Attachment cleanup", () => {
  it("skips a referenced object even if its expiry metadata makes it a cleanup candidate", async ({
    admin,
    harness,
    storage,
  }) => {
    const fileId = await upload(admin, "still referenced");
    const saved = await admin.json(records, "POST", { recordNo: "HT-KEEP", supplements: [fileId] });
    expect(saved.status).toBe(201);
    const signed = await admin.request(`/api/files/${fileId}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };

    // Model a stale deadline independently of the association. Cleanup must check both.
    const now = new Date();
    await harness.db
      .update(schema.sysFiles)
      .set({ expiresAt: now })
      .where(eq(schema.sysFiles.id, fileId));
    const preview = await storage.purgeExpiredFiles({
      now,
      exportCutoff: new Date(0),
      dryRun: true,
    });
    expect(preview.scannedFileCount).toBeGreaterThan(0);
    expect(preview).toMatchObject({
      skippedFileCount: 1,
      failedFileCount: 0,
      deletedObjectCount: 0,
      updatedFileCount: 0,
    });
    expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
    const result = await storage.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
    expect(result.scannedFileCount).toBe(preview.scannedFileCount);
    expect(result.skippedFileCount).toBe(1);
    expect(await (await fetch(downloadUrl)).text()).toBe("still referenced");
  });

  it("preserves the original if cleanup finds a reference from an unregistered business module", async ({
    admin,
    harness,
    storage,
  }) => {
    const id = await upload(admin, "hidden reference", "protected.txt", { bizType: "standalone" });
    const path = `/api/files/${id}`;
    const signed = await admin.request(`${path}/download-url`);
    const { downloadUrl } = (await signed.json()) as FileDownloadUrlResponseDto;
    expect((await admin.json(path, "DELETE")).status).toBe(202);
    // Model stale lifecycle data that the normal business save would reject.
    await harness.db.insert(schema.sysAttachments).values({
      fileId: id,
      entityType: "unregistered",
      entityId: "1",
      field: "material",
      linkedBy: harness.seeded!.superAdminUserId,
      sortOrder: 0,
    });
    const result = await storage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
    expect(result).toMatchObject({ skippedFileCount: 1, deletedObjectCount: 0 });
    expect(await (await fetch(downloadUrl)).text()).toBe("hidden reference");
    expect((await admin.request(path)).status).toBe(404);
  });

  it("logs a failed S3 request, keeps the File unavailable and retries it on the next run", async ({
    admin,
    harness,
    rustfs,
    storage,
  }) => {
    const id = await upload(admin, "delete after expiry");
    const input = { now: new Date(Date.now() + 25 * 3600_000), exportCutoff: new Date(0) };
    const missingBucket = createS3ObjectStorageClient({
      ...rustfs.config,
      bucket: "absent-bucket",
    });
    const settings = createSettingsReader(createConfigValues(harness.db, harness.redis));
    const failed = createFileStorageService({
      extensions: storageExtensions,
      db: harness.db,
      storage: missingBucket,
      settings,
    });
    const errors = vi.spyOn(logger, "error");
    try {
      // A missing bucket is a storage failure even for a single compensating deletion.
      await expect(missingBucket.deleteObject("missing.txt")).rejects.toMatchObject({
        name: "NoSuchBucket",
      });
      expect(await failed.purgeExpiredFiles(input)).toMatchObject({
        failedFileCount: 1,
        updatedFileCount: 0,
        deletedObjectCount: 0,
      });
      expect(errors).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: "storage:cleanup",
          failedFileCount: 1,
        }),
        expect.any(String),
      );
      expect((await admin.request(`/api/files/${id}/download-url`)).status).toBe(404);
      expect(await storage.purgeExpiredFiles(input)).toMatchObject({
        failedFileCount: 0,
        updatedFileCount: 1,
        deletedObjectCount: 1,
      });
    } finally {
      errors.mockRestore();
      missingBucket.close();
    }
  });

  it("keeps a committed attachment through cleanup and rejects a save while its object is being deleted", async ({
    admin,
    harness,
    rustfs,
  }) => {
    const kept = await upload(admin, "bound before cleanup");
    const removed = await upload(admin, "claimed by cleanup");
    const saved = await admin.json(records, "POST", { recordNo: "HT-WINNER", supplements: [kept] });
    expect(saved.status).toBe(201);
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const storage = createFileStorageService({
      extensions: storageExtensions,
      db: harness.db,
      settings: createSettingsReader(createConfigValues(harness.db, harness.redis)),
      storage: {
        ...rustfs.storage,
        async deleteObjects(...args) {
          const deleted = await rustfs.storage.deleteObjects(...args);
          entered.resolve();
          await finish.promise;
          return deleted;
        },
      },
    });
    // Advance the cleanup clock only, so the save would still consider the upload valid.
    const cleanup = storage.purgeExpiredFiles({
      now: new Date(Date.now() + 25 * 3600_000),
      exportCutoff: new Date(0),
    });
    try {
      await withTimeout(5000, () => entered.promise);
      const [retired] = await harness.db
        .select({ status: schema.sysFiles.status })
        .from(schema.sysFiles)
        .where(eq(schema.sysFiles.id, removed))
        .for("update", { noWait: true });
      expect(retired?.status).toBe("pending_cleanup");
      expect((await admin.request(`/api/files/${removed}/download-url`)).status).toBe(404);
      const saving = await withTimeout(5000, () =>
        admin.json(records, "POST", { recordNo: "HT-LOSER", supplements: [removed] }),
      );
      expect(saving.status).toBe(400);
    } finally {
      finish.resolve();
      await cleanup;
    }
    expect((await admin.request(`${records}/HT-LOSER`)).status).toBe(404);
    expect((await admin.request(`/api/files/${removed}/download-url`)).status).toBe(404);
    const signed = await admin.request(`${records}/HT-WINNER/supplements/${kept}/download-url`);
    expect(signed.status).toBe(200);
    const { downloadUrl } = (await signed.json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("bound before cleanup");
  });
});
