import { describe, expect, it } from "vitest";

import {
  appendMonitorSample,
  filterAndSortDisks,
  findPeakDisk,
  resolveOverallSeverity,
  resolveSeverityBadgeVariant,
  resolveUsageAccent,
  resolveUsageSeverity,
  type ServerDiskItem,
  type ServerMonitorData,
} from "@/components/monitor/server-monitor-helpers";

const SAMPLE_DISKS: ServerDiskItem[] = [
  {
    mount: "/",
    fs: "/dev/disk3s1s1",
    type: "APFS",
    sizeBytes: 926_000_000_000,
    usedBytes: 76_000_000_000,
    availableBytes: 145_000_000_000,
    usagePercent: 8.26,
  },
  {
    mount: "/System/Volumes/Data",
    fs: "/dev/disk3s5",
    type: "APFS",
    sizeBytes: 926_000_000_000,
    usedBytes: 700_000_000_000,
    availableBytes: 145_000_000_000,
    usagePercent: 75.5,
  },
  {
    mount: "/var/log",
    fs: "/dev/sda2",
    type: "ext4",
    sizeBytes: 50_000_000_000,
    usedBytes: 45_000_000_000,
    availableBytes: 5_000_000_000,
    usagePercent: 90.0,
  },
];

function createSampleData(overrides?: Partial<ServerMonitorData>): ServerMonitorData {
  return {
    collectedAt: "2026-12-11T04:20:42.000Z",
    id: "17adf8c5-9b77-487e-b2ae-114aecce0a4f",
    role: "api",
    state: "running",
    host: {
      hostname: "api-node-01",
      platform: "darwin",
      distro: "macOS",
      release: "24.3.0",
      arch: "arm64",
      uptimeSeconds: 780_000,
    },
    cpu: {
      manufacturer: "Apple",
      brand: "M2 Pro",
      cores: 10,
      physicalCores: 10,
      speedGhz: 3.5,
      usagePercent: 40,
      userPercent: 25,
      systemPercent: 15,
      loadAvg: [2.1, 1.9, 1.8],
    },
    memory: {
      totalBytes: 32 * 1024 ** 3,
      usedBytes: 16 * 1024 ** 3,
      freeBytes: 8 * 1024 ** 3,
      availableBytes: 16 * 1024 ** 3,
      usagePercent: 50,
    },
    disks: [SAMPLE_DISKS[0]!],
    nodeProcess: {
      version: "v26.8.2",
      pid: 10062,
      uptimeSeconds: 10_380,
      rssBytes: 85 * 1024 ** 2,
      heapTotalBytes: 115 * 1024 ** 2,
      heapUsedBytes: 60 * 1024 ** 2,
      heapUsagePercent: 52.1,
      externalBytes: 10 * 1024 ** 2,
      arrayBuffersBytes: 4 * 1024 ** 2,
    },
    ...overrides,
  };
}

describe("server-monitor-helpers", () => {
  it("resolves severity thresholds, accents, and badge variants", () => {
    expect(resolveUsageSeverity(0)).toBe("healthy");
    expect(resolveUsageSeverity(64.9)).toBe("healthy");
    expect(resolveUsageSeverity(65)).toBe("elevated");
    expect(resolveUsageSeverity(84.9)).toBe("elevated");
    expect(resolveUsageSeverity(85)).toBe("critical");

    expect(resolveUsageAccent(40)).toBe("#10b981");
    expect(resolveUsageAccent(70)).toBe("#f59e0b");
    expect(resolveUsageAccent(92)).toBe("#ef4444");

    expect(resolveSeverityBadgeVariant("healthy")).toBe("success");
    expect(resolveSeverityBadgeVariant("elevated")).toBe("warning");
    expect(resolveSeverityBadgeVariant("critical")).toBe("destructive");
  });

  it("computes overall severity across CPU, memory, heap, and disks", () => {
    const healthy = createSampleData();
    expect(resolveOverallSeverity(healthy)).toBe("healthy");

    const elevatedCpu = createSampleData({
      cpu: { ...healthy.cpu, usagePercent: 72.5 },
    });
    expect(resolveOverallSeverity(elevatedCpu)).toBe("elevated");

    const criticalDisk = createSampleData({ disks: SAMPLE_DISKS });
    expect(resolveOverallSeverity(criticalDisk)).toBe("critical");
  });

  it("finds peak disk and filters/sorts disk list", () => {
    expect(findPeakDisk([])).toBeNull();
    expect(findPeakDisk(SAMPLE_DISKS)?.mount).toBe("/var/log");

    expect(filterAndSortDisks(SAMPLE_DISKS, "", "usage").map((d) => d.mount)).toEqual([
      "/var/log",
      "/System/Volumes/Data",
      "/",
    ]);
    expect(filterAndSortDisks(SAMPLE_DISKS, "", "size").map((d) => d.mount)).toEqual([
      "/System/Volumes/Data",
      "/",
      "/var/log",
    ]);
    expect(filterAndSortDisks(SAMPLE_DISKS, "", "mount").map((d) => d.mount)).toEqual([
      "/",
      "/System/Volumes/Data",
      "/var/log",
    ]);
    expect(filterAndSortDisks(SAMPLE_DISKS, "ext4", "usage").map((d) => d.mount)).toEqual([
      "/var/log",
    ]);
  });

  it("appends session trend samples with deduplication and max window", () => {
    const s1 = { collectedAt: "2026-12-11T04:20:00.000Z", cpuPercent: 40, memoryPercent: 50 };
    const s2 = { collectedAt: "2026-12-11T04:20:05.000Z", cpuPercent: 55, memoryPercent: 52 };
    const s3 = { collectedAt: "2026-12-11T04:20:10.000Z", cpuPercent: 60, memoryPercent: 55 };

    let history = appendMonitorSample([], s1, 2);
    history = appendMonitorSample(history, s1, 2);
    expect(history).toEqual([s1]);

    history = appendMonitorSample(history, s2, 2);
    history = appendMonitorSample(history, s3, 2);
    expect(history).toEqual([s2, s3]);
  });
});
