import { CpuIcon, RamMemoryIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { EChartsCoreOption } from "@tenson/ui/blocks/chart";
import { cn } from "@tenson/ui/lib/utils";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import { EChartsPanel } from "../echarts-panel";
import { resolveUsageSeverity } from "../server-monitor-helpers";
import type { ServerNode } from "./use-server-monitor";

export function ResourceGauges({
  data,
  formatPercent,
  cpuGaugeOption,
  memoryGaugeOption,
}: {
  data: ServerNode;
  formatPercent: (value: number) => string;
  cpuGaugeOption: EChartsCoreOption;
  memoryGaugeOption: EChartsCoreOption;
}) {
  const t = useTranslations("operations");
  const { formatNumber, formatBytes } = useAdminFormat();
  const memorySeverity = resolveUsageSeverity(data?.memory.usagePercent ?? 0);
  const cpuUserRatio = Math.min(100, Math.max(0, data?.cpu.userPercent ?? 0));
  const cpuSystemRatio = Math.min(100 - cpuUserRatio, Math.max(0, data?.cpu.systemPercent ?? 0));
  const cpuIdleRatio = Math.max(0, 100 - cpuUserRatio - cpuSystemRatio);
  const isLoadElevated = Boolean(data && (data.cpu.loadAvg[0] ?? 0) > data.cpu.cores);

  const memoryUsedRatio = Math.min(100, Math.max(0, data?.memory.usagePercent ?? 0));
  const memoryAvailRatio = Math.max(0, 100 - memoryUsedRatio);

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className="flex flex-col rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HugeiconsIcon
              className="text-muted-foreground"
              icon={CpuIcon}
              size={16}
              strokeWidth={1.8}
            />
            <h2 className="text-sm font-semibold">{t("hostCpuLoad")}</h2>
          </div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {data
              ? t("cpuCoreCounts", {
                  logical: data.cpu.cores,
                  physical: data.cpu.physicalCores,
                })
              : "-"}
          </span>
        </div>

        <EChartsPanel ariaLabel={t("hostCpuUsageGauge")} height={200} option={cpuGaugeOption} />

        {/* CPU Mode Split Bar */}
        <div className="mb-3 space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-sky-500 transition-all"
              style={{ width: `${cpuUserRatio}%` }}
            />
            <div
              className="h-full bg-amber-500 transition-all"
              style={{ width: `${cpuSystemRatio}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-sky-500" />
              {t("userMode")} {data ? formatPercent(data.cpu.userPercent) : "-"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-amber-500" />
              {t("kernelMode")} {data ? formatPercent(data.cpu.systemPercent) : "-"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-muted-foreground/30" />
              {t("cpuIdle")} {data ? formatPercent(cpuIdleRatio) : "-"}
            </span>
          </div>
        </div>

        <div className="mt-auto grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
          <div>
            <div className="text-[11px] text-muted-foreground">{t("userMode")}</div>
            <div className="mt-0.5 font-mono font-medium tabular-nums">
              {data ? formatPercent(data.cpu.userPercent) : "-"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">{t("kernelMode")}</div>
            <div className="mt-0.5 font-mono font-medium tabular-nums">
              {data ? formatPercent(data.cpu.systemPercent) : "-"}
            </div>
          </div>
          <div title={isLoadElevated ? t("cpuLoadElevated") : undefined}>
            <div className="text-[11px] text-muted-foreground">{t("loadAverage")}</div>
            <div
              className={cn(
                "mt-0.5 font-mono font-medium tabular-nums",
                isLoadElevated && "text-amber-600 dark:text-amber-400",
              )}
            >
              {data
                ? data.cpu.loadAvg
                    .map((value) => formatNumber(value, { maximumFractionDigits: 2 }))
                    .join(" / ")
                : "-"}
            </div>
          </div>
        </div>
      </section>

      <section className="flex flex-col rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HugeiconsIcon
              className="text-muted-foreground"
              icon={RamMemoryIcon}
              size={16}
              strokeWidth={1.8}
            />
            <h2 className="text-sm font-semibold">{t("hostMemoryUsage")}</h2>
          </div>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {data
              ? `${formatBytes(data.memory.usedBytes)} / ${formatBytes(data.memory.totalBytes)}`
              : "-"}
          </span>
        </div>

        <EChartsPanel
          ariaLabel={t("hostMemoryUsageGauge")}
          height={200}
          option={memoryGaugeOption}
        />

        {/* Memory Composition Bar */}
        <div className="mb-3 space-y-1.5">
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full transition-all",
                memorySeverity === "critical"
                  ? "bg-red-500"
                  : memorySeverity === "elevated"
                    ? "bg-amber-500"
                    : "bg-emerald-500",
              )}
              style={{ width: `${memoryUsedRatio}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
            <span>
              {t("used")} {data ? formatPercent(memoryUsedRatio) : "-"}
            </span>
            <span>
              {t("availableMemory")} {data ? formatPercent(memoryAvailRatio) : "-"}
            </span>
          </div>
        </div>

        <div className="mt-auto grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
          <div>
            <div className="text-[11px] text-muted-foreground">{t("totalMemory")}</div>
            <div className="mt-0.5 font-mono font-medium tabular-nums">
              {data ? formatBytes(data.memory.totalBytes) : "-"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">{t("used")}</div>
            <div className="mt-0.5 font-mono font-medium tabular-nums">
              {data ? formatBytes(data.memory.usedBytes) : "-"}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-muted-foreground">{t("availableMemory")}</div>
            <div className="mt-0.5 font-mono font-medium tabular-nums">
              {data ? formatBytes(data.memory.availableBytes) : "-"}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
