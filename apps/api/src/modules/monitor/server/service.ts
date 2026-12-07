import os from "node:os";

import si from "systeminformation";

import type { ServerMonitorResponseDto } from "./schema";

export const DEFAULT_SERVER_TELEMETRY_TTL_MS = 4_000;

type TelemetryPayload = Omit<ServerMonitorResponseDto, "cached" | "cacheTtlMs">;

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

export interface CreateServerMonitorServiceOptions {
  throttleTtlMs?: number;
  collector?: () => Promise<TelemetryPayload>;
  now?: () => number;
}

/**
 * Throttled host & Node.js runtime telemetry service with in-memory TTL caching and single-flight
 * deduplication so concurrent or frequent refreshes never overwhelm underlying OS probes.
 */
export function createServerMonitorService(options: CreateServerMonitorServiceOptions = {}) {
  const throttleTtlMs = Math.max(500, options.throttleTtlMs ?? DEFAULT_SERVER_TELEMETRY_TTL_MS);
  const collector = options.collector ?? collectHostTelemetry;
  const now = options.now ?? (() => Date.now());

  let cachedSnapshot: { data: TelemetryPayload; expiresAt: number } | null = null;
  let inFlight: Promise<TelemetryPayload> | null = null;

  return {
    async getSnapshot(): Promise<ServerMonitorResponseDto> {
      const currentMs = now();
      if (cachedSnapshot && currentMs < cachedSnapshot.expiresAt) {
        return {
          ...cachedSnapshot.data,
          cached: true,
          cacheTtlMs: throttleTtlMs,
        };
      }

      if (!inFlight) {
        inFlight = collector()
          .then((data) => {
            cachedSnapshot = {
              data,
              expiresAt: now() + throttleTtlMs,
            };
            return data;
          })
          .finally(() => {
            inFlight = null;
          });
      }

      const fresh = await inFlight;
      return {
        ...fresh,
        cached: false,
        cacheTtlMs: throttleTtlMs,
      };
    },
  };
}

export type ServerMonitorService = ReturnType<typeof createServerMonitorService>;
