import { randomUUID } from "node:crypto";
import os from "node:os";

import type { Redis } from "ioredis";
import si from "systeminformation";

import { logger } from "../../../lib/infra/observability";
import { createRedisMonitorClient } from "../../../lib/redis/client";
import { REDIS_KEY_PREFIXES } from "../../../lib/redis/namespaces";
import { type ServerMonitorNode, serverMonitorNodeSchema } from "./schema";

const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_TTL_MS = 3 * HEARTBEAT_INTERVAL_MS;

type TelemetryPayload = Omit<ServerMonitorNode, "id" | "role" | "state">;

interface StaticHostInfo {
  readonly cpuInfo: si.Systeminformation.CpuData;
  readonly osInfo: si.Systeminformation.OsData;
}

let staticHostInfoPromise: Promise<StaticHostInfo> | null = null;

function getStaticHostInfo(): Promise<StaticHostInfo> {
  if (!staticHostInfoPromise) {
    staticHostInfoPromise = Promise.all([si.cpu(), si.osInfo()])
      .then(([cpuInfo, osInfo]) => ({ cpuInfo, osInfo }))
      .catch((error) => {
        staticHostInfoPromise = null;
        throw error;
      });
  }
  return staticHostInfoPromise;
}

export function normalizeDiskTelemetry(
  fsList: readonly si.Systeminformation.FsSizeData[],
): TelemetryPayload["disks"] {
  const seenMounts = new Set<string>();
  const disks: TelemetryPayload["disks"] = [];

  for (const item of fsList) {
    if (!(item.size > 0) || !item.mount || seenMounts.has(item.mount)) {
      continue;
    }
    seenMounts.add(item.mount);
    const sizeBytes = safeNonNegative(item.size);
    const usedBytes = safeNonNegative(item.used);
    const availableDiskBytes = safeNonNegative(item.available);
    const usagePercent =
      Number.isFinite(item.use) && item.use >= 0
        ? clampPercent(item.use)
        : sizeBytes > 0
          ? clampPercent((usedBytes / sizeBytes) * 100)
          : 0;
    disks.push({
      mount: item.mount,
      fs: item.fs || item.mount,
      type: item.type || "unknown",
      sizeBytes,
      usedBytes,
      availableBytes: availableDiskBytes,
      usagePercent,
    });
  }

  return disks;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.min(100, Math.max(0, value)).toFixed(2));
}

function safeNonNegative(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

export async function collectHostTelemetry(): Promise<TelemetryPayload> {
  const [{ cpuInfo, osInfo }, currentLoad, mem, fsList] = await Promise.all([
    getStaticHostInfo(),
    si.currentLoad(),
    si.mem(),
    si.fsSize().catch(() => []),
  ]);

  const memoryUsage = process.memoryUsage();
  const load = os.loadavg();
  const totalBytes = safeNonNegative(mem.total);
  const activeOrUsedBytes = safeNonNegative(mem.active > 0 ? mem.active : mem.used);
  const availableBytes = safeNonNegative(mem.available > 0 ? mem.available : mem.free);
  const memUsagePercent = totalBytes > 0 ? clampPercent((activeOrUsedBytes / totalBytes) * 100) : 0;

  const disks = normalizeDiskTelemetry(fsList);

  const heapTotalBytes = safeNonNegative(memoryUsage.heapTotal);
  const heapUsedBytes = safeNonNegative(memoryUsage.heapUsed);

  return {
    collectedAt: new Date().toISOString(),
    host: {
      hostname: osInfo.hostname || os.hostname(),
      platform: osInfo.platform || process.platform,
      distro: osInfo.distro || os.type(),
      release: osInfo.release || os.release(),
      arch: osInfo.arch || process.arch,
      uptimeSeconds: Math.max(0, Math.floor(os.uptime())),
    },
    cpu: {
      manufacturer: cpuInfo.manufacturer || "Unknown",
      brand: cpuInfo.brand || os.cpus()[0]?.model || "Unknown CPU",
      cores: Math.max(1, cpuInfo.cores || os.cpus().length || 1),
      physicalCores: Math.max(1, cpuInfo.physicalCores || cpuInfo.cores || 1),
      speedGhz: safeNonNegative(cpuInfo.speed),
      usagePercent: clampPercent(currentLoad.currentLoad),
      userPercent: clampPercent(currentLoad.currentLoadUser),
      systemPercent: clampPercent(currentLoad.currentLoadSystem),
      loadAvg: [
        Number((load[0] ?? 0).toFixed(2)),
        Number((load[1] ?? 0).toFixed(2)),
        Number((load[2] ?? 0).toFixed(2)),
      ],
    },
    memory: {
      totalBytes,
      usedBytes: activeOrUsedBytes,
      freeBytes: safeNonNegative(mem.free),
      availableBytes,
      usagePercent: memUsagePercent,
    },
    disks,
    nodeProcess: {
      version: process.version,
      pid: process.pid,
      uptimeSeconds: Math.max(0, Math.floor(process.uptime())),
      rssBytes: safeNonNegative(memoryUsage.rss),
      heapTotalBytes,
      heapUsedBytes,
      heapUsagePercent:
        heapTotalBytes > 0 ? clampPercent((heapUsedBytes / heapTotalBytes) * 100) : 0,
      externalBytes: safeNonNegative(memoryUsage.external),
      arrayBuffersBytes: safeNonNegative(memoryUsage.arrayBuffers),
    },
  };
}

export function startServerNodeHeartbeat(redis: Redis, role: ServerMonitorNode["role"]) {
  const id = randomUUID();
  const key = `${REDIS_KEY_PREFIXES.serverNodes}${id}`;
  const monitorRedis = createRedisMonitorClient(redis);
  void monitorRedis.connect().catch(() => undefined);
  let state: ServerMonitorNode["state"] = "running";
  let sample: TelemetryPayload | undefined;
  let pending = Promise.resolve();
  let sampling = false;
  let stopped = false;

  async function publish() {
    if (sample && !stopped) {
      await monitorRedis.set(
        key,
        JSON.stringify({ ...sample, id, role, state }),
        "PX",
        HEARTBEAT_TTL_MS,
      );
    }
  }

  function logFailure(err: unknown) {
    logger.warn({ err, scope: "monitor:heartbeat", role }, "Could not publish server heartbeat");
  }

  function tick() {
    if (sampling || stopped) return;
    sampling = true;
    pending = pending
      .then(async () => {
        sample = await collectHostTelemetry();
        await publish();
      })
      .catch(logFailure)
      .finally(() => {
        sampling = false;
      });
  }

  tick();
  const timer = setInterval(tick, HEARTBEAT_INTERVAL_MS);
  timer.unref();

  return {
    markDraining() {
      state = "draining";
      pending = pending.then(publish).catch(logFailure);
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      // Order removal after the last write so a graceful exit disappears immediately.
      await pending;
      try {
        await monitorRedis.del(key).catch(logFailure);
      } finally {
        monitorRedis.disconnect();
      }
    },
  };
}

export async function listServerNodes(redis: Redis): Promise<ServerMonitorNode[]> {
  const nodes = new Map<string, ServerMonitorNode>();
  const stream = redis.scanStream({ match: `${REDIS_KEY_PREFIXES.serverNodes}*`, count: 100 });
  for await (const keys of stream as AsyncIterable<string[]>) {
    if (!keys.length) continue;
    const values = await redis.mget(...keys);
    for (const value of values) {
      if (!value) continue;
      try {
        const node = serverMonitorNodeSchema.safeParse(JSON.parse(value));
        if (node.success) nodes.set(node.data.id, node.data);
      } catch (err) {
        logger.warn({ err, scope: "monitor:heartbeat" }, "Ignored malformed server heartbeat");
      }
    }
  }
  return Array.from(nodes.values()).sort(
    (a, b) =>
      a.role.localeCompare(b.role) ||
      a.host.hostname.localeCompare(b.host.hostname) ||
      a.nodeProcess.pid - b.nodeProcess.pid ||
      a.id.localeCompare(b.id),
  );
}
