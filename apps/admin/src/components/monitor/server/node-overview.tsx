import { CpuIcon, HardDriveIcon, Layers01Icon, RamMemoryIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import {
  findPeakDisk,
  resolveSeverityBadgeVariant,
  resolveSeverityTextClass,
  resolveUsageSeverity,
  type UsageSeverity,
} from "../server-monitor-helpers";
import type { ServerNode } from "./use-server-monitor";

export function SeverityBadge({ severity }: { severity: UsageSeverity }) {
  const t = useTranslations("operations");
  const label =
    severity === "critical"
      ? t("pressureCritical")
      : severity === "elevated"
        ? t("pressureElevated")
        : t("pressureHealthy");
  return <DictBadge variant={resolveSeverityBadgeVariant(severity)}>{label}</DictBadge>;
}

function KpiCard({
  icon,
  label,
  value,
  subtext,
  severity,
}: {
  icon: IconSvgElement;
  label: string;
  value: string;
  subtext: string;
  severity: UsageSeverity;
}) {
  return (
    <div className="flex flex-col justify-between gap-2 rounded-xl border bg-card p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-muted/70 text-foreground/80">
            <HugeiconsIcon icon={icon} size={14} strokeWidth={1.8} />
          </span>
          <span className="truncate">{label}</span>
        </div>
        <SeverityBadge severity={severity} />
      </div>
      <div>
        <div
          className={cn(
            "font-mono text-2xl font-semibold tracking-tight tabular-nums",
            resolveSeverityTextClass(severity),
          )}
        >
          {value}
        </div>
        <div className="mt-1 truncate text-xs text-muted-foreground tabular-nums" title={subtext}>
          {subtext}
        </div>
      </div>
    </div>
  );
}

export function ServerMonitorSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div className="space-y-3 rounded-xl border bg-card p-4 shadow-xs" key={idx}>
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-5 w-12 rounded-full" />
            </div>
            <Skeleton className="h-7 w-20" />
            <Skeleton className="h-3.5 w-36" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((idx) => (
          <div className="space-y-4 rounded-xl border bg-card p-5 shadow-xs" key={idx}>
            <div className="flex items-center justify-between">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-28" />
            </div>
            <Skeleton className="mx-auto h-48 w-full rounded-lg" />
            <div className="grid grid-cols-3 gap-2 border-t pt-3">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

export function NodeOverview({
  data,
  formatPercent,
}: {
  data: ServerNode;
  formatPercent: (value: number) => string;
}) {
  const t = useTranslations("operations");
  const { formatBytes } = useAdminFormat();
  const peakDisk = useMemo(() => (data ? findPeakDisk(data.disks) : null), [data]);
  const cpuSeverity = resolveUsageSeverity(data?.cpu.usagePercent ?? 0);
  const memorySeverity = resolveUsageSeverity(data?.memory.usagePercent ?? 0);
  const heapSeverity = resolveUsageSeverity(data?.nodeProcess.heapUsagePercent ?? 0);
  const peakDiskSeverity = resolveUsageSeverity(peakDisk?.usagePercent ?? 0);

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <KpiCard
        icon={CpuIcon}
        label={t("cpuUsage")}
        severity={cpuSeverity}
        subtext={
          data
            ? `${t("cpuCoreCounts", { logical: data.cpu.cores, physical: data.cpu.physicalCores })}${data.cpu.speedGhz > 0 ? ` · ${data.cpu.speedGhz} GHz` : ""}`
            : "-"
        }
        value={data ? formatPercent(data.cpu.usagePercent) : "-"}
      />
      <KpiCard
        icon={RamMemoryIcon}
        label={t("hostMemoryUsage")}
        severity={memorySeverity}
        subtext={
          data
            ? `${formatBytes(data.memory.usedBytes)} / ${formatBytes(data.memory.totalBytes)}`
            : "-"
        }
        value={data ? formatPercent(data.memory.usagePercent) : "-"}
      />
      <KpiCard
        icon={Layers01Icon}
        label={t("nodeHeapMemory")}
        severity={heapSeverity}
        subtext={
          data
            ? `${formatBytes(data.nodeProcess.heapUsedBytes)} / ${formatBytes(data.nodeProcess.heapTotalBytes)}`
            : "-"
        }
        value={data ? formatPercent(data.nodeProcess.heapUsagePercent) : "-"}
      />
      <KpiCard
        icon={HardDriveIcon}
        label={t("diskHighestMount")}
        severity={peakDiskSeverity}
        subtext={
          peakDisk
            ? `${peakDisk.mount} · ${t("diskMountCount", { count: data?.disks.length ?? 0 })}`
            : t("diskMountCount", { count: data?.disks.length ?? 0 })
        }
        value={peakDisk ? formatPercent(peakDisk.usagePercent) : "-"}
      />
    </div>
  );
}
