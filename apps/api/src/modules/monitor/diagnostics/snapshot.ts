import { checkDatabaseHealth, type Database, type DbPool, schema } from "@tenson/db";
import { type HealthCheckResult, measureHealthCheck, redactSensitiveData } from "@tenson/shared";
import { logColdArchiveEnabledSetting, mfaPolicySetting } from "@tenson/shared/settings";
import { count, desc, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import manifest from "../../../../package.json" with { type: "json" };
import { withTimeout } from "../../../lib/async-utils";
import { checkRedisHealth } from "../../../lib/redis/client";
import { resolveStrictSettings, type SettingsReader } from "../../settings/reader";
import type { FileScanner } from "../../storage/scan/scanner";
import type { ObjectStorageClient } from "../../storage/transport/s3";
import { summarizeWebhookHealth } from "../../webhooks/health";
import type { createQueueMonitorService } from "../queues/service";
import { listServerNodes } from "../server/service";
import { diagnosticHealthSchema, snapshotSchema } from "./schema";

interface SnapshotContext {
  db: Database;
  pool: DbPool;
  redis: Redis;
  probeRedis: Redis;
  storage: ObjectStorageClient;
  scanner?: FileScanner;
  settings: SettingsReader;
  enableEmbeddedWorkers: boolean;
  environment: "development" | "test" | "production";
  queueMonitor: Pick<ReturnType<typeof createQueueMonitorService>, "list">;
}

export async function probeHealth(
  check?: (signal: AbortSignal) => Promise<void | HealthCheckResult>,
) {
  if (!check) return { status: "not_configured", latencyMs: null };
  const result = await measureHealthCheck(async () => {
    const measured = await withTimeout(3000, check);
    if (measured && !measured.ok) throw new Error("Health check failed");
  });
  // Probe errors may contain connection strings and hostnames.
  return { status: result.ok ? "ok" : "error", latencyMs: result.latencyMs };
}

export async function checkDiagnosticHealth(
  context: Pick<SnapshotContext, "pool" | "probeRedis" | "storage" | "scanner">,
) {
  const { pool, probeRedis, storage, scanner } = context;
  const [db, redis, s3, clamav] = await Promise.all([
    probeHealth(() => checkDatabaseHealth(pool)),
    probeHealth(() => checkRedisHealth(probeRedis)),
    probeHealth(storage.isConfigured ? (signal) => storage.checkBucket(signal) : undefined),
    probeHealth(scanner?.checkHealth?.bind(scanner)),
  ]);
  return diagnosticHealthSchema.parse({ db, redis, s3, clamav });
}

export function createDiagnosticSnapshot(context: SnapshotContext) {
  const { db, pool, settings, redis, queueMonitor, enableEmbeddedWorkers, environment } = context;
  const files = schema.sysFiles;
  const reports = schema.sysStorageInspections;
  return async () => {
    const generatedAt = new Date().toISOString();
    const [checks, nodes, queues, webhooks, fileCounts, latest, migrations, policy] =
      await Promise.all([
        checkDiagnosticHealth(context),
        listServerNodes(redis),
        queueMonitor.list(),
        summarizeWebhookHealth(db, settings),
        db
          .select({ status: files.status, bizType: files.bizType, count: count() })
          .from(files)
          .groupBy(files.status, files.bizType),
        // Never materialize orphan samples, actor IDs or error details in a snapshot.
        db
          .select({
            status: reports.status,
            startedAt: reports.startedAt,
            finishedAt: reports.finishedAt,
            createdAt: reports.createdAt,
            summary: reports.summary,
            truncated: reports.truncated,
            pendingCleanup: reports.pendingCleanup,
            quarantined: reports.quarantined,
          })
          .from(reports)
          .orderBy(desc(reports.createdAt), desc(reports.id))
          .limit(1),
        db.execute<{ count: number; latest: number | null }>(
          sql`select count(*)::int as count, max(created_at)::float8 as latest from drizzle.__drizzle_migrations`,
        ),
        resolveStrictSettings(settings, {
          coldArchiveEnabled: logColdArchiveEnabledSetting,
          mfaPolicy: mfaPolicySetting,
        }),
      ]);
    const { totalCount, idleCount, waitingCount } = pool;
    const snapshot = {
      meta: {
        schemaVersion: 1,
        generatedAt,
        appVersion: manifest.version,
        nodeVersion: process.version,
        platform: process.platform,
        environment,
      },
      health: checks,
      nodes: nodes.map((node) => ({
        role: node.role,
        status: node.state,
        uptimeSeconds: node.nodeProcess.uptimeSeconds,
        cpuUsagePercent: node.cpu.usagePercent,
        memoryUsagePercent: node.memory.usagePercent,
      })),
      queues: queues.items.map(({ name, counts }) => ({ name, counts })),
      webhooks: webhooks.stats,
      storage: { files: fileCounts, latestInspection: latest[0] ?? null },
      database: {
        migrations: migrations.rows[0],
        pool: { totalCount, idleCount, waitingCount, max: pool.options.max },
      },
      settings: { enableEmbeddedWorkers, ...policy, webhookAlerts: webhooks.policy },
    };
    // Schema projection also strips unknown nested keys from JSONB summaries.
    return snapshotSchema.parse(redactSensitiveData(snapshot));
  };
}
