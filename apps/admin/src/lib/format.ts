import { useFormatter, useTranslations } from "use-intl";

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;
type NumberFormatter = ReturnType<typeof useFormatter>["number"];

export function createAdminFormat(
  formatNumber: NumberFormatter,
  labels: { expired: string; neverExpires: string },
) {
  function formatBytes(bytes: number): string {
    let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
    let index = 0;
    while (value >= 1024 && index < BYTE_UNITS.length - 1) {
      value /= 1024;
      index += 1;
    }
    const decimals = index === 0 ? 0 : 2;
    return (
      formatNumber(value, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }) +
      " " +
      BYTE_UNITS[index]
    );
  }

  function formatDuration(seconds: number, showDays = true): string {
    const wholeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    const days = showDays ? Math.floor(wholeSeconds / 86_400) : 0;
    const hours = Math.floor((wholeSeconds - days * 86_400) / 3_600);
    const minutes = Math.floor((wholeSeconds % 3_600) / 60);
    const unit = (value: number, name: Intl.NumberFormatOptions["unit"]) =>
      formatNumber(value, { style: "unit", unit: name, unitDisplay: "short" });

    if (days > 0)
      return [unit(days, "day"), unit(hours, "hour"), unit(minutes, "minute")].join(" ");
    if (hours > 0) return [unit(hours, "hour"), unit(minutes, "minute")].join(" ");
    if (minutes > 0) return [unit(minutes, "minute"), unit(wholeSeconds % 60, "second")].join(" ");
    return unit(wholeSeconds, "second");
  }

  function formatTtl(ttlSeconds: number): string {
    if (ttlSeconds === -1) return labels.neverExpires;
    if (!Number.isFinite(ttlSeconds) || ttlSeconds < 0) return labels.expired;
    return formatDuration(ttlSeconds, false);
  }

  return { formatNumber, formatBytes, formatDuration, formatTtl };
}

export function useAdminFormat() {
  const formatter = useFormatter();
  const t = useTranslations("regional");
  return createAdminFormat(formatter.number, {
    expired: t("expired"),
    neverExpires: t("neverExpires"),
  });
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
