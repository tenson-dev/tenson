import type { ApiComponents } from "@workspace/api-client";
import type { DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";

export type ServerMonitorData = ApiComponents["schemas"]["ServerMonitorResponse"];
export type ServerDiskItem = ApiComponents["schemas"]["ServerDiskItem"];

export type UsageSeverity = "healthy" | "elevated" | "critical";
export type DiskSortKey = "usage" | "size" | "mount";

export interface MonitorTrendSample {
  collectedAt: string;
  cpuPercent: number;
  memoryPercent: number;
}

const SEVERITY_RANK: Record<UsageSeverity, number> = {
  healthy: 0,
  elevated: 1,
  critical: 2,
};

export function resolveUsageSeverity(percent: number): UsageSeverity {
  if (percent >= 85) return "critical";
  if (percent >= 65) return "elevated";
  return "healthy";
}

export function resolveUsageAccent(percent: number): string {
  const severity = resolveUsageSeverity(percent);
  if (severity === "critical") return "#ef4444";
  if (severity === "elevated") return "#f59e0b";
  return "#10b981";
}

export function resolveSeverityBadgeVariant(severity: UsageSeverity): DictBadgeVariant {
  if (severity === "critical") return "destructive";
  if (severity === "elevated") return "warning";
  return "success";
}

export function resolveSeverityTextClass(severity: UsageSeverity): string {
  if (severity === "critical") return "text-red-600 dark:text-red-400";
  if (severity === "elevated") return "text-amber-600 dark:text-amber-400";
  return "text-emerald-600 dark:text-emerald-400";
}

export function resolveProgressIndicatorClass(severity: UsageSeverity): string {
  if (severity === "critical") return "[&_[data-slot=progress-indicator]]:bg-red-500";
  if (severity === "elevated") return "[&_[data-slot=progress-indicator]]:bg-amber-500";
  return "[&_[data-slot=progress-indicator]]:bg-emerald-500";
}

export function findPeakDisk(disks: readonly ServerDiskItem[]): ServerDiskItem | null {
  let peak: ServerDiskItem | null = null;
  for (const disk of disks) {
    if (
      peak === null ||
      disk.usagePercent > peak.usagePercent ||
      (disk.usagePercent === peak.usagePercent && disk.sizeBytes > peak.sizeBytes)
    ) {
      peak = disk;
    }
  }
  return peak;
}

export interface ServerMonitorSeverityInput {
  cpu: { usagePercent: number };
  memory: { usagePercent: number };
  nodeProcess: { heapUsagePercent: number };
  disks: readonly ServerDiskItem[];
}

export function resolveOverallSeverity(data: ServerMonitorSeverityInput): UsageSeverity {
  const peakDisk = findPeakDisk(data.disks);
  const candidates: UsageSeverity[] = [
    resolveUsageSeverity(data.cpu.usagePercent),
    resolveUsageSeverity(data.memory.usagePercent),
    resolveUsageSeverity(data.nodeProcess.heapUsagePercent),
    ...(peakDisk ? [resolveUsageSeverity(peakDisk.usagePercent)] : []),
  ];
  let worst: UsageSeverity = "healthy";
  for (const candidate of candidates) {
    if (SEVERITY_RANK[candidate] > SEVERITY_RANK[worst]) {
      worst = candidate;
    }
  }
  return worst;
}

export function filterAndSortDisks(
  disks: readonly ServerDiskItem[],
  keyword: string,
  sortBy: DiskSortKey,
): ServerDiskItem[] {
  const normalized = keyword.trim().toLowerCase();
  const filtered = normalized
    ? disks.filter(
        (disk) =>
          disk.mount.toLowerCase().includes(normalized) ||
          disk.fs.toLowerCase().includes(normalized) ||
          disk.type.toLowerCase().includes(normalized),
      )
    : [...disks];

  return filtered.toSorted((a, b) => {
    if (sortBy === "usage") {
      if (b.usagePercent !== a.usagePercent) return b.usagePercent - a.usagePercent;
      return b.sizeBytes - a.sizeBytes;
    }
    if (sortBy === "size") {
      if (b.sizeBytes !== a.sizeBytes) return b.sizeBytes - a.sizeBytes;
      return b.usagePercent - a.usagePercent;
    }
    return a.mount.localeCompare(b.mount);
  });
}

export function appendMonitorSample(
  history: readonly MonitorTrendSample[],
  sample: MonitorTrendSample,
  maxSamples = 20,
): MonitorTrendSample[] {
  const last = history[history.length - 1];
  if (last && last.collectedAt === sample.collectedAt) {
    return [...history];
  }
  const next = [...history, sample];
  return next.length > maxSamples ? next.slice(next.length - maxSamples) : next;
}
