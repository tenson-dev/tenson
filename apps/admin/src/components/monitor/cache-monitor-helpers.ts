import type { DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";

export type HitRateTone = "healthy" | "moderate" | "low" | "unknown";
export type TtlTone = "persistent" | "expired" | "expiring" | "normal";
export type PreviewFormat = "json" | "text";

export function resolveHitRateTone(hitRatePercent: number | null | undefined): HitRateTone {
  if (hitRatePercent === null || hitRatePercent === undefined || !Number.isFinite(hitRatePercent)) {
    return "unknown";
  }
  if (hitRatePercent >= 80) return "healthy";
  if (hitRatePercent >= 50) return "moderate";
  return "low";
}

export function resolveHitRateTextClass(tone: HitRateTone): string {
  switch (tone) {
    case "healthy":
      return "text-emerald-600 dark:text-emerald-400";
    case "moderate":
      return "text-amber-600 dark:text-amber-400";
    case "low":
      return "text-red-600 dark:text-red-400";
    default:
      return "text-foreground";
  }
}

export function resolveHitRateProgressClass(tone: HitRateTone): string {
  switch (tone) {
    case "healthy":
      return "[&_[data-slot=progress-indicator]]:bg-emerald-500";
    case "moderate":
      return "[&_[data-slot=progress-indicator]]:bg-amber-500";
    case "low":
      return "[&_[data-slot=progress-indicator]]:bg-red-500";
    default:
      return "";
  }
}

const REDIS_TYPE_BADGE_VARIANTS: Record<string, DictBadgeVariant> = {
  string: "info",
  hash: "default",
  list: "success",
  set: "warning",
  zset: "warning",
  stream: "default",
};

export function resolveRedisTypeBadgeVariant(type: string): DictBadgeVariant {
  const normalized = type.trim().toLowerCase();
  return Object.hasOwn(REDIS_TYPE_BADGE_VARIANTS, normalized)
    ? REDIS_TYPE_BADGE_VARIANTS[normalized]!
    : "secondary";
}

export function resolveTtlTone(ttlSeconds: number): TtlTone {
  if (ttlSeconds === -1) return "persistent";
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 0) return "expired";
  if (ttlSeconds <= 60) return "expiring";
  return "normal";
}

export function resolveTtlTextClass(tone: TtlTone): string {
  switch (tone) {
    case "expiring":
      return "text-amber-600 dark:text-amber-400";
    case "expired":
      return "text-destructive";
    case "persistent":
      return "text-muted-foreground/80";
    default:
      return "text-muted-foreground";
  }
}

export function computePeakMemoryRatio(usedBytes: number, peakBytes: number): number {
  if (!Number.isFinite(usedBytes) || !Number.isFinite(peakBytes) || peakBytes <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (usedBytes / peakBytes) * 100));
}

export function detectPreviewFormat(preview: string): PreviewFormat {
  const trimmed = preview.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      return "text";
    }
  }
  return "text";
}
