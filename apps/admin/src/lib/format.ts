/**
 * Pure telemetry & monitor formatting helpers plus Server Monitor polling interval policy.
 */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(unitIdx === 0 ? 0 : 2)} ${BYTE_UNITS[unitIdx]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 秒";
  const wholeSeconds = Math.floor(seconds);
  const days = Math.floor(wholeSeconds / 86_400);
  const hours = Math.floor((wholeSeconds % 86_400) / 3_600);
  const mins = Math.floor((wholeSeconds % 3_600) / 60);
  const secs = wholeSeconds % 60;
  if (days > 0) return `${days} 天 ${hours} 小时 ${mins} 分`;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  if (mins > 0) return `${mins} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

export function formatTtl(ttlSeconds: number): string {
  if (!Number.isFinite(ttlSeconds)) return "已过期";
  if (ttlSeconds === -1) return "永不过期";
  if (ttlSeconds < 0) return "已过期";
  const wholeSeconds = Math.floor(ttlSeconds);
  if (wholeSeconds < 60) return `${wholeSeconds}s`;
  if (wholeSeconds < 3_600) {
    const mins = Math.floor(wholeSeconds / 60);
    const secs = wholeSeconds % 60;
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(wholeSeconds / 3_600);
  const mins = Math.floor((wholeSeconds % 3_600) / 60);
  return `${hours}h ${mins}m`;
}

export const SERVER_REFRESH_INTERVAL_OPTIONS = [
  { label: "自动刷新：关闭", value: 0 },
  { label: "每 5 秒刷新", value: 5_000 },
  { label: "每 10 秒刷新", value: 10_000 },
  { label: "每 30 秒刷新", value: 30_000 },
] as const;

const ALLOWED_REFRESH_INTERVALS = new Set<number>(
  SERVER_REFRESH_INTERVAL_OPTIONS.map((opt) => opt.value),
);

/**
 * Converts a selected refresh interval in milliseconds to a TanStack Query `refetchInterval`.
 */
export function resolveServerRefreshInterval(intervalMs: number): number | false {
  if (!ALLOWED_REFRESH_INTERVALS.has(intervalMs) || intervalMs <= 0) {
    return false;
  }
  return intervalMs;
}
