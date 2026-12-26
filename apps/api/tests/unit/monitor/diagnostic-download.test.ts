import { createDb, type DbPool } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import type { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { createQueueRegistry } from "../../../src/lib/infra/bullmq";
import type { ApiRuntime } from "../../../src/lib/runtime/api";
import { createAuditMiddlewareFactory } from "../../../src/middlewares/audit";
import type { ConfigValues } from "../../../src/modules/configs/values";
import { createStorageInspections } from "../../../src/modules/monitor/diagnostics/inspections";
import { createDiagnosticsRoute } from "../../../src/modules/monitor/diagnostics/route";
import { createDiagnosticSnapshot } from "../../../src/modules/monitor/diagnostics/snapshot";
import { createSettingsReader } from "../../../src/modules/settings/reader";
import { createUnconfiguredObjectStorageClient } from "../../../src/modules/storage/transport/s3";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";

it("downloads an allowlisted snapshot with no raw probe errors or persisted sample fields and audits only the action", async () => {
  const audits: unknown[][] = [];
  // Exercise Drizzle's projection and timestamp conversion without a network listener.
  const pool = {
    options: { max: 12, password: "private-password" },
    totalCount: 3,
    idleCount: 2,
    waitingCount: 0,
    connect: async () => ({ query: async () => {}, release: () => {} }),
    query: async ({ text }: { text: string }, params: unknown[]) => {
      if (text.includes("sys_audit_logs")) audits.push(params);
      if (text.includes("__drizzle_migrations")) return { rows: [{ count: 4, latest: 1234 }] };
      if (text.includes("sys_webhook_subscriptions")) return { rows: [[2, 1]] };
      if (text.includes("sys_storage_inspections")) {
        const totals = { count: 1, bytes: 2, key: "private-object" };
        const summary = {
          managed: { ...totals },
          grace_period: { ...totals },
          orphan: { ...totals },
          retained: { ...totals },
          unmanaged: { ...totals },
          orphanSample: ["private-sample"],
        };
        return {
          rows: [["completed", null, null, new Date().toISOString(), summary, false, 0, 1]],
        };
      }
      return { rows: [] };
    },
  } as unknown as DbPool;
  const db = createDb(pool);
  const redis = {
    status: "ready",
    ping: async () => "PONG",
    scanStream: () => [],
  } as unknown as Redis;
  const settings = createSettingsReader({
    queryValues: async () => new Map(),
    getByKey: async () => null,
  } as unknown as ConfigValues);
  const storage = createUnconfiguredObjectStorageClient();
  const diagnosticSnapshot = createDiagnosticSnapshot({
    db,
    pool,
    settings,
    redis,
    probeRedis: redis,
    storage,
    environment: "test",
    enableEmbeddedWorkers: true,
    scanner: {
      scan: async () => "clean",
      checkHealth: async () => {
        throw new Error("private-host");
      },
    },
    queueMonitor: { list: async () => ({ items: [] }) },
  });
  const audit = createAuditMiddlewareFactory({ db });
  const router = createDiagnosticsRoute({
    diagnosticSnapshot,
    protect: ({ audit: policy } = {}) =>
      typeof policy === "object" ? [audit(policy.action, policy)] : [],
  } as ApiRuntime);
  const response = await router.request("/api/monitor/diagnostics/snapshot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"name":"private-user"}',
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-disposition")).toMatch(
    /attachment; filename=tenson-diagnostic-snapshot-\d+\.json/,
  );
  const text = await response.text();
  expect(text).not.toContain("private-");
  expect(JSON.parse(text)).toMatchObject({
    settings: { enableEmbeddedWorkers: true, coldArchiveEnabled: false },
    storage: { latestInspection: { summary: { orphan: { count: 1, bytes: 2 } } } },
    database: { pool: { max: 12 } },
    health: {
      db: { status: "ok" },
      redis: { status: "ok" },
      s3: { status: "not_configured" },
      clamav: { status: "error" },
    },
  });
  expect(audits).toHaveLength(1);
  expect(audits[0]).toContain(PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT);
  expect(JSON.stringify(audits)).not.toContain("private-");
});

it("rejects unconfigured storage and a held lease before inserting or queueing a report", async () => {
  const set = vi.fn(async () => null);
  const redis = { set } as unknown as Redis;
  const db = createDb({} as DbPool);
  const deps = {
    db,
    redis,
    settings: createSettingsReader({} as ConfigValues),
    queueRegistry: createQueueRegistry(),
  };
  const unavailable = createStorageInspections({
    ...deps,
    storage: createUnconfiguredObjectStorageClient(),
  });
  await expect(unavailable.trigger("actor")).rejects.toMatchObject({ status: 503 });
  expect(set).not.toHaveBeenCalled();
  const busy = createStorageInspections({ ...deps, storage: createInMemoryObjectStorageClient() });
  await expect(busy.trigger("actor")).rejects.toMatchObject({ status: 409 });
  expect(set).toHaveBeenCalledWith(
    "{monitor}:storage-inspect:lock",
    expect.any(String),
    "PX",
    expect.any(Number),
    "NX",
  );
  expect(deps.queueRegistry.list()).toEqual([]);
});
