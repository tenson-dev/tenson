import { test } from "vitest";

import { createConfigValues } from "../../src/modules/configs/values";
import { createSettingsReader } from "../../src/modules/settings/reader";
import { createFileStorageService, createS3ObjectStorageClient } from "../../src/modules/storage";
import { createAttachmentParticipantFactory } from "./file-upload";
import { createApiTestHarness } from "./harness";
import { startRustFsTestContainer } from "./rustfs";

export const records = "/api/attachment-examples";

// Share only the bucket. Each test needs independent Sessions, rate limits and
// cleanup candidates, and the API closes its own S3 client when disposed.
export const attachmentTest = test
  // oxlint-disable-next-line no-empty-pattern -- Vitest requires destructuring even for a fixture with no dependencies.
  .extend("rustfs", { scope: "worker" }, async ({}, { onCleanup }) => {
    const rustfs = await startRustFsTestContainer();
    onCleanup(rustfs.stop);
    return rustfs;
  })
  .extend("harness", async ({ rustfs }, { onCleanup }) => {
    const harness = await createApiTestHarness({
      seed: true,
      enableDemoModules: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
    });
    onCleanup(harness.dispose);
    return harness;
  })
  .extend("admin", ({ harness }) => harness.signIn("admin", "Admin123!"))
  .extend("participant", ({ harness, admin }) => createAttachmentParticipantFactory(harness, admin))
  .extend("storage", ({ harness, rustfs }) =>
    createFileStorageService({
      db: harness.db,
      storage: rustfs.storage,
      settings: createSettingsReader(createConfigValues(harness.db, harness.redis)),
    }),
  );
