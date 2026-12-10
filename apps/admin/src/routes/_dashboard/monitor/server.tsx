import { createFileRoute } from "@tanstack/react-router";
import { usePreference } from "@ui-sdk/react/preferences";
import { PERMISSIONS } from "@workspace/shared";
import type { EChartsCoreOption } from "@workspace/ui/blocks/chart";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Progress } from "@workspace/ui/components/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { EChartsPanel } from "../../../components/monitor/echarts-panel";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { createAdminTranslator } from "../../../i18n/messages";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminColorScheme } from "../../../lib/color-scheme";
import { useAdminDateTime } from "../../../lib/date";
import {
  useAdminFormat,
  resolveServerRefreshInterval,
  SERVER_REFRESH_INTERVAL_OPTIONS,
} from "../../../lib/format";

interface MonitorChartPalette {
  axisLabel: string;
  track: string;
  splitLine: string;
  barAccent: string;
}

function getMonitorChartPalette(isDark: boolean): MonitorChartPalette {
  return isDark
    ? {
        axisLabel: "#94a3b8",
        track: "rgba(148, 163, 184, 0.22)",
        splitLine: "rgba(148, 163, 184, 0.16)",
        barAccent: "#60a5fa",
      }
    : {
        axisLabel: "#64748b",
        track: "rgba(148, 163, 184, 0.2)",
        splitLine: "rgba(148, 163, 184, 0.18)",
        barAccent: "#3b82f6",
      };
}

function buildGaugeOption(
  title: string,
  value: number,
  accentColor: string,
  palette: MonitorChartPalette,
  formatPercent: (value: number) => string,
): EChartsCoreOption {
  return {
    tooltip: { valueFormatter: (value: unknown) => formatPercent(Number(value)) },
    series: [
      {
        name: title,
        type: "gauge",
        startAngle: 205,
        endAngle: -25,
        min: 0,
        max: 100,
        progress: {
          show: true,
          roundCap: true,
          width: 14,
          itemStyle: { color: accentColor },
        },
        axisLine: {
          roundCap: true,
          lineStyle: { width: 14, color: [[1, palette.track]] },
        },
        pointer: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { show: false },
        title: {
          show: true,
          offsetCenter: [0, "30%"],
          fontSize: 12,
          color: palette.axisLabel,
        },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, "-5%"],
          fontSize: 28,
          fontWeight: 600,
          formatter: formatPercent,
          color: accentColor,
        },
        data: [{ value: Number(value.toFixed(1)), name: title }],
      },
    ],
  };
}

function resolveUsageAccent(percent: number): string {
  if (percent >= 85) return "#ef4444";
  if (percent >= 65) return "#f59e0b";
  return "#10b981";
}

export const Route = createFileRoute("/_dashboard/monitor/server")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_SERVER_VIEW),
  component: ServerMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("operations.serverMonitoring") }],
  }),
});

function ServerMonitorPage() {
  const t = useTranslations("operations");
  const { formatBytes, formatDuration, formatNumber } = useAdminFormat();
  const formatPercent = useCallback(
    (value: number) => formatNumber(value / 100, { style: "percent", maximumFractionDigits: 2 }),
    [formatNumber],
  );
  const formatDateTime = useAdminDateTime();
  const { resolved } = usePreference(useAdminColorScheme());
  const chartPalette = useMemo(() => getMonitorChartPalette(resolved === "dark"), [resolved]);
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(0);
  const refreshOptions = SERVER_REFRESH_INTERVAL_OPTIONS.map(({ value }) => ({
    value: String(value),
    label: value === 0 ? t("autoRefreshOff") : t("autoRefreshEvery", { seconds: value / 1000 }),
  }));

  const serverQuery = $api.useQuery(
    "get",
    "/api/monitor/server",
    {},
    {
      refetchInterval: resolveServerRefreshInterval(refreshIntervalMs),
    },
  );

  const data = serverQuery.data;

  const cpuGaugeOption = useMemo(
    () =>
      buildGaugeOption(
        t("cpuUsage"),
        data?.cpu.usagePercent ?? 0,
        resolveUsageAccent(data?.cpu.usagePercent ?? 0),
        chartPalette,
        formatPercent,
      ),
    [chartPalette, data?.cpu.usagePercent, formatPercent, t],
  );

  const memoryGaugeOption = useMemo(
    () =>
      buildGaugeOption(
        t("memoryUsage"),
        data?.memory.usagePercent ?? 0,
        resolveUsageAccent(data?.memory.usagePercent ?? 0),
        chartPalette,
        formatPercent,
      ),
    [chartPalette, data?.memory.usagePercent, formatPercent, t],
  );

  const nodeMemoryBarOption = useMemo<EChartsCoreOption>(() => {
    const proc = data?.nodeProcess;
    const toMb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(2));
    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (value: unknown) =>
          formatNumber(Number(value), {
            style: "unit",
            unit: "megabyte",
            maximumFractionDigits: 2,
          }),
      },
      grid: { left: 16, right: 20, top: 18, bottom: 26, containLabel: true },
      xAxis: {
        type: "category",
        data: [t("rss"), t("heapTotal"), t("heapUsed"), t("externalMemory")],
        axisLabel: { color: chartPalette.axisLabel, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        name: "MB",
        nameTextStyle: { color: chartPalette.axisLabel, fontSize: 11 },
        axisLabel: { color: chartPalette.axisLabel, fontSize: 11 },
        splitLine: { lineStyle: { color: chartPalette.splitLine } },
      },
      series: [
        {
          type: "bar",
          barWidth: "44%",
          itemStyle: { borderRadius: [6, 6, 0, 0], color: chartPalette.barAccent },
          data: proc
            ? [
                toMb(proc.rssBytes),
                toMb(proc.heapTotalBytes),
                toMb(proc.heapUsedBytes),
                toMb(proc.externalBytes),
              ]
            : [0, 0, 0, 0],
        },
      ],
    };
  }, [chartPalette, data?.nodeProcess, formatNumber, t]);

  return (
    <div className="mx-auto w-full space-y-5 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{t("serverMonitoring")}</h1>
            {data ? (
              <DictBadge variant={data.cached ? "secondary" : "success"}>
                {data.cached ? t("cachedSample") : t("liveSample")}
              </DictBadge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("serverSampling", { time: data ? formatDateTime(data.collectedAt) : "-" })}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select<string>
            items={refreshOptions}
            onValueChange={(next) => {
              if (next !== null) {
                setRefreshIntervalMs(Number(next));
              }
            }}
            value={String(refreshIntervalMs)}
          >
            <SelectTrigger aria-label={t("autoRefreshInterval")} className="text-xs" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {refreshOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            disabled={serverQuery.isFetching}
            onClick={() => void serverQuery.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {serverQuery.isFetching ? t("collecting") : t("refreshNow")}
          </Button>
        </div>
      </div>

      {serverQuery.isError ? (
        <QueryErrorAlert
          message={t("serverMetricsLoadFailed")}
          onRetry={() => void serverQuery.refetch()}
        />
      ) : null}

      {/* Top row: CPU & Memory Gauges */}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t("hostCpuLoad")}</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {data
                ? t("cpuCoreCounts", { logical: data.cpu.cores, physical: data.cpu.physicalCores })
                : "-"}
            </span>
          </div>
          <EChartsPanel ariaLabel={t("hostCpuUsageGauge")} height={220} option={cpuGaugeOption} />
          <div className="grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
            <div>
              <div className="text-[11px] text-muted-foreground">{t("userMode")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatPercent(data.cpu.userPercent) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">{t("kernelMode")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatPercent(data.cpu.systemPercent) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">{t("loadAverage")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data
                  ? data.cpu.loadAvg
                      .map((value) => formatNumber(value, { maximumFractionDigits: 2 }))
                      .join(" / ")
                  : "-"}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-xl border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t("hostMemoryUsage")}</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {data
                ? `${formatBytes(data.memory.usedBytes)} / ${formatBytes(data.memory.totalBytes)}`
                : "-"}
            </span>
          </div>
          <EChartsPanel
            ariaLabel={t("hostMemoryUsageGauge")}
            height={220}
            option={memoryGaugeOption}
          />
          <div className="grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
            <div>
              <div className="text-[11px] text-muted-foreground">{t("totalMemory")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatBytes(data.memory.totalBytes) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">{t("used")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatBytes(data.memory.usedBytes) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">{t("availableMemory")}</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatBytes(data.memory.availableBytes) : "-"}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Middle row: Node.js Heap Bar Chart & Runtime Metadata */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-xl border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{t("nodeJsProcessMemoryBreakdown")}</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {t("heapUsageValue", {
                percent: data ? formatPercent(data.nodeProcess.heapUsagePercent) : "-",
              })}
            </span>
          </div>
          <EChartsPanel
            ariaLabel={t("nodeJsProcessMemoryBreakdownChart")}
            height={220}
            option={nodeMemoryBarOption}
          />
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
          <h2 className="text-sm font-semibold">{t("nodeAndProcessInformation")}</h2>
          <dl className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("hostname")}</dt>
              <dd className="mt-0.5 truncate font-mono font-medium">
                {data?.host.hostname ?? "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("osArchitecture")}</dt>
              <dd className="mt-0.5 truncate font-mono font-medium">
                {data ? `${data.host.distro} (${data.host.arch})` : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("cpuModel")}</dt>
              <dd className="mt-0.5 truncate font-medium" title={data?.cpu.brand}>
                {data?.cpu.brand ?? "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("nodeJsVersionPid")}</dt>
              <dd className="mt-0.5 font-mono font-medium">
                {data ? `${data.nodeProcess.version} (PID ${data.nodeProcess.pid})` : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("hostUptime")}</dt>
              <dd className="mt-0.5 font-medium">
                {data ? formatDuration(data.host.uptimeSeconds) : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">{t("apiProcessUptime")}</dt>
              <dd className="mt-0.5 font-medium">
                {data ? formatDuration(data.nodeProcess.uptimeSeconds) : "-"}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Bottom section: Disk Filesystems */}
      <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t("diskUsage")}</h2>
          <span className="text-xs text-muted-foreground">
            {t("diskMountCount", { count: data?.disks.length ?? 0 })}
          </span>
        </div>

        <div className="overflow-hidden rounded-lg border border-border/70">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                  {t("mountPath")}
                </TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                  {t("fileSystem")}
                </TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">{t("type")}</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                  {t("usedTotal")}
                </TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">
                  {t("available")}
                </TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">{t("usage")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data || data.disks.length === 0 ? (
                <TableRow>
                  <TableCell className="px-3 py-6 text-center text-muted-foreground" colSpan={6}>
                    {serverQuery.isPending
                      ? t("collectingDiskPartitionInformation")
                      : t("noDiskMountsAvailable")}
                  </TableCell>
                </TableRow>
              ) : (
                data.disks.map((disk) => (
                  <TableRow className="hover:bg-muted/30" key={disk.mount}>
                    <TableCell className="px-3 py-2 font-mono font-medium">{disk.mount}</TableCell>
                    <TableCell className="max-w-[200px] truncate px-3 py-2 font-mono text-muted-foreground">
                      {disk.fs}
                    </TableCell>
                    <TableCell className="px-3 py-2 font-mono text-muted-foreground">
                      {disk.type}
                    </TableCell>
                    <TableCell className="px-3 py-2 font-mono">
                      {formatBytes(disk.usedBytes)} / {formatBytes(disk.sizeBytes)}
                    </TableCell>
                    <TableCell className="px-3 py-2 font-mono text-muted-foreground">
                      {formatBytes(disk.availableBytes)}
                    </TableCell>
                    <TableCell
                      aria-label={t("diskUsageValue", {
                        percent: formatPercent(disk.usagePercent),
                      })}
                      className="px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <Progress
                          aria-label={t("diskUsageMount", { mount: disk.mount })}
                          className="w-24 [&_[data-slot=progress-track]]:h-1.5"
                          value={Math.min(100, disk.usagePercent)}
                        />
                        <span className="font-mono font-medium">
                          {formatPercent(disk.usagePercent)}
                        </span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  );
}
