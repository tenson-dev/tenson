import type { Readable } from "node:stream";

import { type Database, schema } from "@tenson/db";
import { FILE_STATUSES } from "@tenson/shared";
import { Worker } from "bullmq";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { startReconciliation, withTimeout } from "../../../lib/async-utils";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createBullMQQueue,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/infra/bullmq";
import { logger } from "../../../lib/infra/observability";
import type { FileStorageService } from "../service";
import type { ObjectStorageClient } from "../transport/s3";
import { releasedUploadState, UPLOAD_TTL_MS } from "../uploads";

export interface FileScanner {
  checkHealth?: (signal: AbortSignal) => Promise<void>;
  scan: (content: Readable, signal: AbortSignal) => Promise<"clean" | "infected">;
}

interface ScanDependencies {
  db: Database;
  storage: ObjectStorageClient;
  scanner: FileScanner;
  onRelease: FileStorageService["onRelease"];
}

const files = schema.sysFiles;
const awaitingScan = and(
  eq(files.status, FILE_STATUSES.PENDING_SCAN),
  gt(files.expiresAt, sql`now()`),
);

async function scanFile({ db, storage, scanner, onRelease }: ScanDependencies, id: number) {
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

  if (verdict !== "clean" && verdict !== "infected") {
    throw new Error("File scanner returned no verdict");
  }
  await db.transaction(async (tx) => {
    // Waiting for another writer can outlast the deadline. Read the clock after taking the lock.
    const [current] = await tx.select().from(files).where(eq(files.id, id)).for("update");
    if (!current) return;
    if (verdict === "clean") {
      if (current.status !== FILE_STATUSES.PENDING_SCAN) return;
      const [released] = await tx
        .update(files)
        .set(releasedUploadState(current))
        .where(and(eq(files.id, id), gt(files.expiresAt, sql`statement_timestamp()`)))
        .returning();
      if (released) await onRelease(tx, released);
      return;
    }

    // A detection still needs an audit entry if the deadline elapsed or cleanup won the lock.
    // Never move a retired File back out of cleanup.
    if (current.status === FILE_STATUSES.QUARANTINED) return;
    const retired =
      current.status === FILE_STATUSES.CLEANED || current.status === FILE_STATUSES.PENDING_CLEANUP;
    const status = retired ? current.status : FILE_STATUSES.QUARANTINED;
    if (!retired) {
      await tx.update(files).set({ status, expiresAt: new Date() }).where(eq(files.id, id));
    }
    // The Worker acts on its own behalf. Store only identifiers, never content or scanner output.
    await tx.insert(schema.sysAuditLogs).values({
      action: "system:file:quarantine",
      method: "WORKER",
      path: `/api/files/${id}`,
      statusCode: 200,
      durationMs: Date.now() - started,
      payload: {
        before: { id, status: current.status },
        after: { id, status },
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
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      // Keep a failed job ID through the upload deadline so dispatch cannot reset its retry budget.
      removeOnFail: { age: UPLOAD_TTL_MS / 1000 },
    },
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
