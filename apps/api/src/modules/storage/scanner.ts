import type { Readable } from "node:stream";

import { type Database, schema } from "@workspace/db";
import { FILE_BIZ_TYPES, FILE_STATUSES } from "@workspace/shared";
import { Worker } from "bullmq";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { startReconciliation, withTimeout } from "../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../lib/bullmq";
import { logger } from "../../lib/observability";
import type { ObjectStorageClient } from "./s3";

export interface FileScanner {
  scan: (content: Readable, signal: AbortSignal) => Promise<"clean" | "infected">;
}

interface ScanDependencies {
  db: Database;
  storage: ObjectStorageClient;
  scanner: FileScanner;
}

const files = schema.sysFiles;
const awaitingScan = and(
  eq(files.status, FILE_STATUSES.PENDING_SCAN),
  gt(files.expiresAt, sql`now()`),
);

async function scanFile({ db, storage, scanner }: ScanDependencies, id: number) {
  const pending = and(eq(files.id, id), awaitingScan);
  const [file] = await db.select().from(files).where(pending);
  if (!file) return;

  const started = Date.now();
  const verdict = await withTimeout(30_000, async (signal) => {
    const stream = await storage.readObject(file.objectKey, { signal });
    try {
      return await scanner.scan(stream, signal);
    } finally {
      stream.destroy();
    }
  });

  // Recheck status and deadline at publication. A delayed result must never undo cleanup.
  if (verdict === "clean") {
    await db
      .update(files)
      .set({
        status: FILE_STATUSES.READY,
        expiresAt: file.bizType === FILE_BIZ_TYPES.STANDALONE ? null : file.expiresAt,
      })
      .where(pending);
    return;
  }
  if (verdict !== "infected") throw new Error("File scanner returned no verdict");
  await db.transaction(async (tx) => {
    const [quarantined] = await tx
      .update(files)
      .set({ status: FILE_STATUSES.QUARANTINED, expiresAt: new Date() })
      .where(pending)
      .returning({ id: files.id, status: files.status });
    if (!quarantined) return;
    // The Worker acts on its own behalf. Store only identifiers, never content or scanner output.
    await tx.insert(schema.sysAuditLogs).values({
      action: "system:file:quarantine",
      method: "WORKER",
      path: `/api/files/${id}`,
      statusCode: 200,
      durationMs: Date.now() - started,
      payload: {
        before: { id, status: file.status },
        after: quarantined,
        meta: { createdBy: file.createdBy },
      },
    });
  });
}

export function startFileScanWorker(
  deps: ScanDependencies & { redis: Redis; queueRegistry: QueueRegistry },
) {
  const queueName = QUEUE_NAMES.FILE_SCANS;
  const queue = createBullMQQueue<{ fileId: number }>(deps.redis, queueName, {
    queueRegistry: deps.queueRegistry,
    defaultJobOptions: { attempts: 3, backoff: { type: "exponential", delay: 2000 } },
  });
  const worker = new Worker<{ fileId: number }>(
    queueName,
    (job) => scanFile(deps, job.data.fileId),
    { connection: createBullMQConnectionOptions(deps.redis), prefix: BULLMQ_KEY_PREFIX },
  );
  worker.on("failed", (job, err) => {
    logger.error({ scope: "storage:scan", fileId: job?.data.fileId, err }, "File scan failed");
  });
  const handle = wrapManagedWorker(worker, { queueName, logTag: "storage:scan" });

  // PostgreSQL is the durable queue of unscanned files. Dispatch only committed rows,
  // with stable BullMQ IDs so multiple Workers can observe the same pending batch.
  const batchSize = 100;
  let cursor = 0;
  const stop = startReconciliation(
    1000,
    async () => {
      const batch = await deps.db
        .select({ fileId: files.id })
        .from(files)
        .where(and(awaitingScan, gt(files.id, cursor)))
        .orderBy(files.id)
        .limit(batchSize);
      if (batch.length) {
        await queue.addBulk(
          batch.map((data) => ({
            name: "scan",
            data,
            opts: { jobId: `file-scan-${data.fileId}` },
          })),
        );
      }
      cursor = batch.length === batchSize ? batch.at(-1)!.fileId : 0;
    },
    (err) => logger.error({ scope: "storage:scan", err }, "File scan dispatch failed"),
  );
  return {
    waitUntilReady: handle.waitUntilReady,
    async close() {
      await stop();
      await handle.close();
    },
  };
}
