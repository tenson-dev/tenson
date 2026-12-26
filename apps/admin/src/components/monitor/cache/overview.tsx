import {
  Activity01Icon,
  Database01Icon,
  RamMemoryIcon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { Progress } from "@tenson/ui/components/progress";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import {
  computePeakMemoryRatio,
  resolveHitRateProgressClass,
  resolveHitRateTextClass,
  resolveHitRateTone,
} from "../cache-monitor-helpers";

function CacheKpiCard({
  icon,
  label,
  value,
  valueClassName,
  subtext,
  progress,
  progressClassName,
}: {
  icon: IconSvgElement;
  label: string;
  value: string;
  valueClassName?: string;
  subtext: string;
  progress?: number | null;
  progressClassName?: string;
}) {
  return (
    <div className="flex flex-col justify-between gap-2.5 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/70 text-foreground/80">
          <HugeiconsIcon icon={icon} size={14} strokeWidth={1.8} />
        </span>
        <span className="truncate">{label}</span>
      </div>
      <div className="space-y-1.5">
        <div
          className={cn(
            "font-mono text-2xl font-semibold tracking-tight tabular-nums",
            valueClassName,
          )}
        >
          {value}
        </div>
        {progress !== undefined && progress !== null ? (
          <Progress
            aria-label={label}
            className={cn("h-1.5", progressClassName)}
            value={progress}
          />
        ) : null}
        <div className="truncate text-xs text-muted-foreground tabular-nums" title={subtext}>
          {subtext}
        </div>
      </div>
    </div>
  );
}

function CacheKpiSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map((idx) => (
        <div className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" key={idx}>
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-md" />
            <Skeleton className="h-3.5 w-28" />
          </div>
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3.5 w-36" />
        </div>
      ))}
    </div>
  );
}

export function CacheOverview({
  overview,
  pending,
}: {
  overview: ApiComponents["schemas"]["CacheOverviewResponse"] | undefined;
  pending: boolean;
}) {
  const t = useTranslations("operations");
  const { formatBytes, formatDuration, formatNumber } = useAdminFormat();
  const hitRateTone = resolveHitRateTone(overview?.hitRatePercent);
  const memoryPeakRatio = overview
    ? computePeakMemoryRatio(overview.usedMemoryBytes, overview.usedMemoryPeakBytes)
    : null;
  return pending && !overview ? (
    <CacheKpiSkeleton />
  ) : (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <CacheKpiCard
        icon={ServerStack01Icon}
        label={t("redisVersionUptime")}
        subtext={t("cacheUptime", {
          duration: overview ? formatDuration(overview.uptimeSeconds) : "-",
        })}
        value={overview ? `v${overview.redisVersion}` : "-"}
      />
      <CacheKpiCard
        icon={RamMemoryIcon}
        label={t("memoryUsagePeak")}
        progress={memoryPeakRatio}
        subtext={t("peakMemory", {
          value: overview ? formatBytes(overview.usedMemoryPeakBytes) : "-",
        })}
        value={overview ? formatBytes(overview.usedMemoryBytes) : "-"}
      />
      <CacheKpiCard
        icon={Database01Icon}
        label={t("keysInDatabaseConnections")}
        subtext={t("cacheActivity", {
          clients: overview ? formatNumber(overview.connectedClients) : "-",
          ops: overview?.instantaneousOpsPerSec ?? 0,
        })}
        value={overview ? formatNumber(overview.totalKeys) : "-"}
      />
      <CacheKpiCard
        icon={Activity01Icon}
        label={t("cacheHitRate")}
        progress={
          overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
            ? overview.hitRatePercent
            : null
        }
        progressClassName={resolveHitRateProgressClass(hitRateTone)}
        subtext={t("cacheHitsAndMisses", {
          hits: overview?.keyspaceHits ?? 0,
          misses: overview?.keyspaceMisses ?? 0,
        })}
        value={
          overview?.hitRatePercent !== null && overview?.hitRatePercent !== undefined
            ? formatNumber(overview.hitRatePercent / 100, {
                style: "percent",
                maximumFractionDigits: 2,
              })
            : t("noStatisticsAvailable")
        }
        valueClassName={resolveHitRateTextClass(hitRateTone)}
      />
    </div>
  );
}
