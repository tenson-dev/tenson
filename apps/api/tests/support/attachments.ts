import { test } from "vitest";

import { storageExtensions } from "../../src/lib/runtime/storage";
import { createConfigValues } from "../../src/modules/configs/values";
import { createSettingsReader } from "../../src/modules/settings/reader";
import { createFileStorageService, createS3ObjectStorageClient } from "../../src/modules/storage";
import { createAttachmentParticipantFactory } from "./file-upload";
import { createApiTestHarness, type ApiTestHarness, waitForCondition } from "./harness";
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
      extensions: storageExtensions,
      db: harness.db,
      storage: rustfs.storage,
      settings: createSettingsReader(createConfigValues(harness.db, harness.redis)),
    }),
  );

async function blockedBy(harness: ApiTestHarness, pid: number) {
  const { rows } = await harness.pool.query<{ pid: number }>(
    "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))",
    [pid],
  );
  return rows[0]?.pid;
}

export async function overlapRequests(
  harness: ApiTestHarness,
  table: "sys_attachments" | "sys_files",
  first: () => Promise<Response>,
  second: () => Promise<Response>,
) {
  const gate = await harness.pool.connect();
  let earlier: Promise<Response>;
  let later: Promise<Response>;
  try {
    await gate.query("BEGIN");
    // SHARE allows reads and row locks. Pause the first write while it owns
    // the file so that the second request competes for the same original.
    await gate.query(`LOCK TABLE ${table} IN SHARE MODE`);
    const {
      rows: [blocker],
    } = await gate.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    earlier = first();
    let writer: number | undefined;
    await waitForCondition(async () => {
      writer = await blockedBy(harness, blocker!.pid);
      return writer !== undefined;
    });
    // A competing operation may reject immediately or wait for the winner.
    let finished = false;
    later = second().then((response) => {
      finished = true;
      return response;
    });
    await waitForCondition(
      async () => finished || (await blockedBy(harness, writer!)) !== undefined,
    );
  } finally {
    await gate.query("ROLLBACK");
    gate.release();
  }
  return Promise.all([earlier, later]);
}
