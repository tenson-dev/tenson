import { randomUUID } from "node:crypto";

import { type Database, schema } from "@tenson/db";
import { FILE_STATUSES } from "@tenson/shared";
import { logColdArchivePrefixSetting } from "@tenson/shared/settings";
import { Worker } from "bullmq";
import { and, count, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { withTimeout } from "../../../lib/async-utils";
import { DomainError } from "../../../lib/errors";
import {
  BULLMQ_KEY_PREFIX,
  createBullMQConnectionOptions,
  createManagedQueueHandle,
  type ManagedWorkerHandle,
  QUEUE_NAMES,
  type QueueRegistry,
  wrapManagedWorker,
} from "../../../lib/infra/bullmq";
import { RELEASE_LOCK_LUA, RENEW_LOCK_LUA } from "../../../lib/redis/lock";
import { REDIS_KEY_PREFIXES } from "../../../lib/redis/namespaces";
import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";
import {
  createStoragePrefixRegistry,
  type StoragePrefix,
} from "../../storage/governance/prefix-registry";
import type { ObjectStorageClient } from "../../storage/transport/s3";
import { scanStorage } from "./scan";

const table = schema.sysStorageInspections;
const { orphanSample: sampleColumn, ...historyColumns } = getTableColumns(table);
const queueName = QUEUE_NAMES.STORAGE_INSPECTIONS;
const lockKey = REDIS_KEY_PREFIXES.storageInspection + "lock";
const leaseMs = 15 * 60_000;
type Payload = { inspectionId: string };

export function createStorageInspections({
  db,
  redis,
  storage,
  settings,
  queueRegistry,
  prefixes,
}: {
  db: Database;
  redis: Redis;
  storage: ObjectStorageClient;
  settings: SettingsReader;
  queueRegistry: QueueRegistry;
  prefixes?: readonly StoragePrefix[];
}) {
  const queue = createManagedQueueHandle<Payload>(redis, queueName, { queueRegistry });
  let worker: ManagedWorkerHandle<Payload> | undefined;

  function release(id: string) {
    return redis.eval(RELEASE_LOCK_LUA, 1, lockKey, id);
  }

  function fail(id: string, errorMessage: string) {
    const now = new Date();
    return db
      .update(table)
      .set({ status: "failed", errorMessage, finishedAt: now, updatedAt: now })
      .where(and(eq(table.id, id), inArray(table.status, ["pending", "running"])));
  }

  async function trigger(triggeredBy: string) {
    if (!storage.isConfigured)
      throw new DomainError(503, "SERVICE_UNAVAILABLE", "errors.storageNotConfigured");
    const id = randomUUID();
    if (!(await redis.set(lockKey, id, "PX", leaseMs, "NX")))
      throw DomainError.conflict("errors.storageInspectionBusy");
    try {
      const [row] = await db.insert(table).values({ id, triggeredBy }).returning(historyColumns);
      await queue.getQueue().add("inspect", { inspectionId: id }, { jobId: id });
      return row!;
    } catch (error) {
      try {
        await fail(id, "Could not enqueue storage inspection");
      } finally {
        await release(id);
      }
      throw error;
    }
  }

  async function run(id: string) {
    const startedAt = new Date();
    let stage = "claiming the inspection";
    try {
      // A delayed job must never start under a newer report's lease.
      async function renew() {
        if (!(await redis.eval(RENEW_LOCK_LUA, 1, lockKey, id, leaseMs)))
          throw new Error("Storage inspection lease expired");
      }
      await renew();
      const claimed = await db
        .update(table)
        .set({ status: "running", startedAt, updatedAt: startedAt })
        .where(and(eq(table.id, id), eq(table.status, "pending")))
        .returning({ id: table.id });
      if (!claimed.length) throw new Error("Storage inspection already claimed");
      stage = "resolving storage prefixes";
      const archive = await resolveStrictSetting(settings, logColdArchivePrefixSetting);
      const registry = createStoragePrefixRegistry(db, archive, prefixes);
      // Keep long scans single-flight and stop before reading another page if ownership changed.
      stage = "checking object ownership";
      const result = await scanStorage(
        {
          async listObjects(options) {
            await renew();
            return withTimeout(60_000, (signal) => storage.listObjects({ ...options, signal }));
          },
        },
        registry,
        startedAt,
      );
      await renew();
      stage = "saving the inspection report";
      const files = schema.sysFiles;
      const [counts] = await db
        .select({
          pendingCleanup:
            sql<number>`count(*) filter (where ${files.status}='pending_cleanup')`.mapWith(Number),
          quarantined: sql<number>`count(*) filter (where ${files.status}='quarantined')`.mapWith(
            Number,
          ),
        })
        .from(files)
        .where(inArray(files.status, [FILE_STATUSES.PENDING_CLEANUP, FILE_STATUSES.QUARANTINED]));
      const now = new Date();
      await db
        .update(table)
        .set({ ...result, ...counts, status: "completed", finishedAt: now, updatedAt: now })
        .where(and(eq(table.id, id), eq(table.status, "running")));
    } catch {
      // SDK and database errors may contain object keys, endpoints or SQL parameters.
      const message = `Storage inspection failed while ${stage}`;
      await fail(id, message);
      throw new Error(message);
    } finally {
      await release(id);
    }
  }

  return {
    trigger,
    async list({ page, pageSize }: { page: number; pageSize: number }) {
      const [items, totals] = await Promise.all([
        db
          .select(historyColumns)
          .from(table)
          .orderBy(desc(table.createdAt), desc(table.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.select({ total: count() }).from(table),
      ]);
      return { items, total: totals[0]!.total, page, pageSize };
    },
    async detail(id: string) {
      const [row] = await db
        .select({ ...historyColumns, orphanSample: sampleColumn })
        .from(table)
        .where(eq(table.id, id));
      if (!row) throw DomainError.notFound("errors.storageInspectionNotFound");
      return row;
    },
    startWorker() {
      worker ??= wrapManagedWorker(
        new Worker<Payload>(queueName, (job) => run(job.data.inspectionId), {
          prefix: BULLMQ_KEY_PREFIX,
          connection: createBullMQConnectionOptions(redis),
        }),
        { queueName, logTag: "storage:inspect" },
      );
      return worker;
    },
    async close() {
      await worker?.close();
      await queue.close();
    },
  };
}
