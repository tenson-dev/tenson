import {
  Activity01Icon,
  Clock01Icon,
  Copy01Icon,
  CpuIcon,
  HardDriveIcon,
  Layers01Icon,
  RamMemoryIcon,
  Search01Icon,
  ServerStack01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { createFileRoute } from "@tanstack/react-router";
import { usePreference } from "@ui-sdk/react/preferences";
import { PERMISSIONS } from "@workspace/shared";
import type { EChartsCoreOption } from "@workspace/ui/blocks/chart";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Input } from "@workspace/ui/components/input";
import { Progress } from "@workspace/ui/components/progress";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@workspace/ui/components/segmented-control";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table";
import { toast } from "@workspace/ui/components/toast";
import { cn } from "@workspace/ui/lib/utils";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { EChartsPanel } from "../../../components/monitor/echarts-panel";
import {
  appendMonitorSample,
  type DiskSortKey,
  filterAndSortDisks,
  findPeakDisk,
  type MonitorTrendSample,
  resolveOverallSeverity,
  resolveProgressIndicatorClass,
  resolveSeverityBadgeVariant,
  resolveSeverityTextClass,
  resolveUsageAccent,
  resolveUsageSeverity,
  type UsageSeverity,
} from "../../../components/monitor/server-monitor-helpers";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { RefreshButton } from "../../../components/refresh-button";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminColorScheme } from "../../../lib/color-scheme";
import { useAdminDateTime } from "../../../lib/date";
import {
  resolveServerRefreshInterval,
  SERVER_REFRESH_INTERVAL_OPTIONS,
  useAdminFormat,
} from "../../../lib/format";

interface MonitorChartPalette {
  axisLabel: string;
  track: string;
  splitLine: string;
  rssBar: string;
  heapTotalBar: string;
  externalBar: string;
  arrayBufferBar: string;
  cpuLine: string;
  memoryLine: string;
}

function getMonitorChartPalette(isDark: boolean): MonitorChartPalette {
  return isDark
    ? {
        axisLabel: "#94a3b8",
        track: "rgba(148, 163, 184, 0.22)",
        splitLine: "rgba(148, 163, 184, 0.14)",
        rssBar: "#60a5fa",
        heapTotalBar: "#818cf8",
        externalBar: "#2dd4bf",
        arrayBufferBar: "#a78bfa",
        cpuLine: "#38bdf8",
        memoryLine: "#f472b6",
      }
    : {
        axisLabel: "#64748b",
        track: "rgba(148, 163, 184, 0.2)",
        splitLine: "rgba(148, 163, 184, 0.16)",
        rssBar: "#3b82f6",
        heapTotalBar: "#6366f1",
        externalBar: "#14b8a6",
        arrayBufferBar: "#8b5cf6",
        cpuLine: "#0284c7",
        memoryLine: "#db2777",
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
    tooltip: { valueFormatter: (raw: unknown) => formatPercent(Number(raw)) },
    series: [
      {
        name: title,
        type: "gauge",
        center: ["50%", "56%"],
        radius: "92%",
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
          offsetCenter: [0, "28%"],
          fontSize: 12,
          color: palette.axisLabel,
        },
        detail: {
          valueAnimation: true,
          offsetCenter: [0, "-4%"],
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

function SeverityBadge({ severity }: { severity: UsageSeverity }) {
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

function ServerMonitorSkeleton() {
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

export const Route = createFileRoute("/_dashboard/monitor/server")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_SERVER_VIEW),
  component: ServerMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.serverMonitoring") }],
  }),
});

function ServerMonitorPage() {
  const t = useTranslations("operations");
  const { formatBytes, formatDuration, formatNumber } = useAdminFormat();
  const formatPercent = useCallback(
    (value: number) =>
      formatNumber(value / 100, {
        style: "percent",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    [formatNumber],
  );
  const formatDateTime = useAdminDateTime();
  const { resolved } = usePreference(useAdminColorScheme());
  const chartPalette = useMemo(() => getMonitorChartPalette(resolved === "dark"), [resolved]);
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(0);
  const [diskKeyword, setDiskKeyword] = useState("");
  const [diskSortBy, setDiskSortBy] = useState<DiskSortKey>("usage");
  const [copiedHostname, setCopiedHostname] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string>();
  const [trendState, setTrendState] = useState<{
    nodeId: string | null;
    lastCollectedAt: string | null;
    samples: MonitorTrendSample[];
  }>({ nodeId: null, lastCollectedAt: null, samples: [] });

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

  const nodes = serverQuery.data?.nodes;
  const data = nodes?.find((node) => node.id === selectedNodeId) ?? nodes?.[0];

  if (data && (data.id !== trendState.nodeId || data.collectedAt !== trendState.lastCollectedAt)) {
    setTrendState({
      nodeId: data.id,
      lastCollectedAt: data.collectedAt,
      samples: appendMonitorSample(trendState.nodeId === data.id ? trendState.samples : [], {
        collectedAt: data.collectedAt,
        cpuPercent: Number(data.cpu.usagePercent.toFixed(1)),
        memoryPercent: Number(data.memory.usagePercent.toFixed(1)),
      }),
    });
  }
  const trendHistory = trendState.samples;

  const overallSeverity = useMemo(() => (data ? resolveOverallSeverity(data) : "healthy"), [data]);
  const peakDisk = useMemo(() => (data ? findPeakDisk(data.disks) : null), [data]);
  const visibleDisks = useMemo(
    () => (data ? filterAndSortDisks(data.disks, diskKeyword, diskSortBy) : []),
    [data, diskKeyword, diskSortBy],
  );

  const cpuSeverity = resolveUsageSeverity(data?.cpu.usagePercent ?? 0);
  const memorySeverity = resolveUsageSeverity(data?.memory.usagePercent ?? 0);
  const heapSeverity = resolveUsageSeverity(data?.nodeProcess.heapUsagePercent ?? 0);
  const peakDiskSeverity = resolveUsageSeverity(peakDisk?.usagePercent ?? 0);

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

  const trendOption = useMemo<EChartsCoreOption>(() => {
    const labels = trendHistory.map((item) => formatDateTime(item.collectedAt, "pp"));
    return {
      tooltip: {
        trigger: "axis",
        valueFormatter: (value: unknown) => formatPercent(Number(value)),
      },
      legend: {
        top: 0,
        right: 8,
        textStyle: { color: chartPalette.axisLabel, fontSize: 11 },
      },
      grid: { left: 12, right: 16, top: 32, bottom: 20, containLabel: true },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: labels,
        axisLabel: { color: chartPalette.axisLabel, fontSize: 11 },
        axisLine: { lineStyle: { color: chartPalette.splitLine } },
      },
      yAxis: {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: {
          color: chartPalette.axisLabel,
          fontSize: 11,
          formatter: "{value}%",
        },
        splitLine: { lineStyle: { color: chartPalette.splitLine } },
      },
      series: [
        {
          name: t("cpuUsage"),
          type: "line",
          smooth: true,
          showSymbol: trendHistory.length <= 12,
          symbolSize: 5,
          lineStyle: { width: 2, color: chartPalette.cpuLine },
          itemStyle: { color: chartPalette.cpuLine },
          areaStyle: { opacity: 0.12, color: chartPalette.cpuLine },
          data: trendHistory.map((item) => item.cpuPercent),
        },
        {
          name: t("memoryUsage"),
          type: "line",
          smooth: true,
          showSymbol: trendHistory.length <= 12,
          symbolSize: 5,
          lineStyle: { width: 2, color: chartPalette.memoryLine },
          itemStyle: { color: chartPalette.memoryLine },
          areaStyle: { opacity: 0.12, color: chartPalette.memoryLine },
          data: trendHistory.map((item) => item.memoryPercent),
        },
      ],
    };
  }, [chartPalette, formatDateTime, formatPercent, t, trendHistory]);

  const nodeMemoryBarOption = useMemo<EChartsCoreOption>(() => {
    const proc = data?.nodeProcess;
    const toMb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(1));
    const heapUsedAccent = resolveUsageAccent(proc?.heapUsagePercent ?? 0);

    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (value: unknown) =>
          formatNumber(Number(value), {
            style: "unit",
            unit: "megabyte",
            maximumFractionDigits: 1,
          }),
      },
      grid: { left: 12, right: 16, top: 38, bottom: 24, containLabel: true },
      xAxis: {
        type: "category",
        data: [t("rss"), t("heapTotal"), t("heapUsed"), t("externalMemory"), t("arrayBuffers")],
        axisLabel: {
          color: chartPalette.axisLabel,
          fontSize: 11,
          interval: 0,
          overflow: "truncate",
          width: 132,
        },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: chartPalette.splitLine } },
      },
      yAxis: {
        type: "value",
        name: "MB",
        nameGap: 14,
        nameTextStyle: {
          color: chartPalette.axisLabel,
          fontSize: 11,
          align: "right",
          padding: [0, 6, 0, 0],
        },
        axisLabel: { color: chartPalette.axisLabel, fontSize: 11 },
        splitLine: { lineStyle: { color: chartPalette.splitLine } },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 44,
          label: {
            show: true,
            position: "top",
            distance: 6,
            fontSize: 11,
            color: chartPalette.axisLabel,
            formatter: "{c}",
          },
          data: proc
            ? [
                {
                  value: toMb(proc.rssBytes),
                  itemStyle: { borderRadius: [6, 6, 0, 0], color: chartPalette.rssBar },
                },
                {
                  value: toMb(proc.heapTotalBytes),
                  itemStyle: { borderRadius: [6, 6, 0, 0], color: chartPalette.heapTotalBar },
                },
                {
                  value: toMb(proc.heapUsedBytes),
                  itemStyle: { borderRadius: [6, 6, 0, 0], color: heapUsedAccent },
                },
                {
                  value: toMb(proc.externalBytes),
                  itemStyle: { borderRadius: [6, 6, 0, 0], color: chartPalette.externalBar },
                },
                {
                  value: toMb(proc.arrayBuffersBytes),
                  itemStyle: { borderRadius: [6, 6, 0, 0], color: chartPalette.arrayBufferBar },
                },
              ]
            : [0, 0, 0, 0, 0],
        },
      ],
    };
  }, [chartPalette, data?.nodeProcess, formatNumber, t]);

  const handleCopyHostname = async () => {
    const hostname = data?.host.hostname;
    if (!hostname) return;
    try {
      await navigator.clipboard.writeText(hostname);
      setCopiedHostname(true);
      toast.success(t("hostnameCopied", { hostname }));
      window.setTimeout(() => setCopiedHostname(false), 1800);
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  const cpuUserRatio = Math.min(100, Math.max(0, data?.cpu.userPercent ?? 0));
  const cpuSystemRatio = Math.min(100 - cpuUserRatio, Math.max(0, data?.cpu.systemPercent ?? 0));
  const cpuIdleRatio = Math.max(0, 100 - cpuUserRatio - cpuSystemRatio);
  const isLoadElevated = Boolean(data && (data.cpu.loadAvg[0] ?? 0) > data.cpu.cores);

  const memoryUsedRatio = Math.min(100, Math.max(0, data?.memory.usagePercent ?? 0));
  const memoryAvailRatio = Math.max(0, 100 - memoryUsedRatio);

  return (
    <div className="mx-auto w-full space-y-5 py-6">
      {/* Header & Live Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{t("serverMonitoring")}</h1>
            {data ? <SeverityBadge severity={overallSeverity} /> : null}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t("serverSampling", { time: data ? formatDateTime(data.collectedAt) : "-" })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select<string>
            items={refreshOptions}
            onValueChange={(next) => {
              if (next !== null) {
                setRefreshIntervalMs(Number(next));
              }
            }}
            value={String(refreshIntervalMs)}
          >
            <SelectTrigger
              aria-label={t("autoRefreshInterval")}
              className="gap-1.5 text-xs"
              size="sm"
            >
              <HugeiconsIcon
                className={cn(
                  "shrink-0",
                  refreshIntervalMs > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-muted-foreground",
                )}
                icon={Clock01Icon}
                size={14}
                strokeWidth={1.8}
              />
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

          <RefreshButton
            onRefresh={() => serverQuery.refetch()}
            refreshing={serverQuery.isFetching}
          />
        </div>
      </div>

      {serverQuery.isError ? (
        <QueryErrorAlert
          message={t("serverMetricsLoadFailed")}
          onRetry={() => void serverQuery.refetch()}
        />
      ) : null}

      {nodes?.length ? (
        <ul className="flex flex-wrap gap-2">
          {nodes.map((node) => (
            <li key={node.id}>
              <Button
                aria-pressed={data?.id === node.id}
                onClick={() => setSelectedNodeId(node.id)}
                size="sm"
                type="button"
                variant={data?.id === node.id ? "secondary" : "outline"}
              >
                <span>{t(node.role === "api" ? "serverNodeApi" : "serverNodeWorker")}</span>
                <span className="font-mono text-xs">
                  {node.host.hostname} / {node.nodeProcess.pid}
                </span>
                <DictBadge variant={node.state === "running" ? "success" : "warning"}>
                  {t(node.state === "running" ? "serverNodeRunning" : "serverNodeDraining")}
                </DictBadge>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {serverQuery.isPending && !data ? (
        <ServerMonitorSkeleton />
      ) : !data ? (
        !serverQuery.isError && (
          <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
            {t("serverNodesEmpty")}
          </p>
        )
      ) : (
        <>
          {/* At-a-glance KPI Summary Strip */}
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

          {/* Core Resource Telemetry: CPU & Memory Gauges */}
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

              <EChartsPanel
                ariaLabel={t("hostCpuUsageGauge")}
                height={200}
                option={cpuGaugeOption}
              />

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

          {/* Progressive Session Sampling Trend (shown once >= 2 samples collected) */}
          {trendHistory.length >= 2 ? (
            <section className="rounded-xl border bg-card p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HugeiconsIcon
                    className="text-muted-foreground"
                    icon={Activity01Icon}
                    size={16}
                    strokeWidth={1.8}
                  />
                  <h2 className="text-sm font-semibold">{t("sessionSamplingTrend")}</h2>
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("sessionSamplingTrendCount", { count: trendHistory.length })}
                </span>
              </div>
              <EChartsPanel
                ariaLabel={t("sessionSamplingTrendChart")}
                height={180}
                option={trendOption}
              />
            </section>
          ) : null}

          {/* Node.js Memory Breakdown & Runtime Metadata */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="flex h-full flex-col rounded-xl border bg-card p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <HugeiconsIcon
                    className="text-muted-foreground"
                    icon={Layers01Icon}
                    size={16}
                    strokeWidth={1.8}
                  />
                  <h2 className="text-sm font-semibold">{t("nodeJsProcessMemoryBreakdown")}</h2>
                </div>
                <DictBadge variant={resolveSeverityBadgeVariant(heapSeverity)}>
                  {t("heapUsageValue", {
                    percent: data ? formatPercent(data.nodeProcess.heapUsagePercent) : "-",
                  })}
                </DictBadge>
              </div>

              <div className="mt-2 flex-1">
                <EChartsPanel
                  ariaLabel={t("nodeJsProcessMemoryBreakdownChart")}
                  height={236}
                  option={nodeMemoryBarOption}
                />
              </div>

              <div className="mt-2 grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("rss")}</div>
                  <div className="mt-0.5 font-mono font-medium tabular-nums">
                    {data ? formatBytes(data.nodeProcess.rssBytes) : "-"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("heapUsed")}</div>
                  <div className="mt-0.5 font-mono font-medium tabular-nums">
                    {data
                      ? `${formatBytes(data.nodeProcess.heapUsedBytes)} / ${formatBytes(data.nodeProcess.heapTotalBytes)}`
                      : "-"}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t("arrayBuffers")}</div>
                  <div className="mt-0.5 font-mono font-medium tabular-nums">
                    {data ? formatBytes(data.nodeProcess.arrayBuffersBytes) : "-"}
                  </div>
                </div>
              </div>
            </section>

            <section className="flex h-full flex-col rounded-xl border bg-card p-5 shadow-xs">
              <div className="flex items-center gap-2">
                <HugeiconsIcon
                  className="text-muted-foreground"
                  icon={ServerStack01Icon}
                  size={16}
                  strokeWidth={1.8}
                />
                <h2 className="text-sm font-semibold">{t("nodeAndProcessInformation")}</h2>
              </div>

              <dl className="mt-3 grid flex-1 grid-rows-6 divide-y divide-border/60 text-xs">
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("hostname")}</dt>
                  <dd className="flex min-w-0 items-center gap-1.5 font-mono font-medium">
                    <span className="truncate" title={data?.host.hostname}>
                      {data?.host.hostname ?? "-"}
                    </span>
                    {data?.host.hostname ? (
                      <Button
                        aria-label={t("copyHostname")}
                        className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
                        onClick={() => void handleCopyHostname()}
                        size="icon-xs"
                        type="button"
                        variant="ghost"
                      >
                        <HugeiconsIcon
                          icon={copiedHostname ? Tick02Icon : Copy01Icon}
                          size={13}
                          strokeWidth={1.8}
                        />
                      </Button>
                    ) : null}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("osArchitecture")}</dt>
                  <dd
                    className="truncate font-mono font-medium"
                    title={
                      data
                        ? `${data.host.distro} ${data.host.release} (${data.host.arch})`
                        : undefined
                    }
                  >
                    {data ? `${data.host.distro} ${data.host.release} (${data.host.arch})` : "-"}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("cpuModel")}</dt>
                  <dd className="truncate font-medium" title={data?.cpu.brand}>
                    {data
                      ? `${data.cpu.brand}${data.cpu.speedGhz > 0 ? ` · ${data.cpu.speedGhz} GHz` : ""}`
                      : "-"}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("nodeJsVersionPid")}</dt>
                  <dd className="font-mono font-medium tabular-nums">
                    {data ? `${data.nodeProcess.version} (PID ${data.nodeProcess.pid})` : "-"}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("hostUptime")}</dt>
                  <dd className="font-medium tabular-nums">
                    {data ? formatDuration(data.host.uptimeSeconds) : "-"}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t("apiProcessUptime")}</dt>
                  <dd className="font-medium tabular-nums">
                    {data ? formatDuration(data.nodeProcess.uptimeSeconds) : "-"}
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          {/* Bottom section: Disk Filesystems */}
          <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <HugeiconsIcon
                  className="text-muted-foreground"
                  icon={HardDriveIcon}
                  size={16}
                  strokeWidth={1.8}
                />
                <h2 className="text-sm font-semibold">{t("diskUsage")}</h2>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {diskKeyword.trim()
                    ? t("diskMountFilteredCount", {
                        visible: visibleDisks.length,
                        total: data?.disks.length ?? 0,
                      })
                    : t("diskMountCount", { count: data?.disks.length ?? 0 })}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <HugeiconsIcon
                    className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
                    icon={Search01Icon}
                    size={13}
                    strokeWidth={1.8}
                  />
                  <Input
                    aria-label={t("diskFilterSearchLabel")}
                    className="h-8 w-56 pl-8 text-xs md:text-xs"
                    onChange={(event) => setDiskKeyword(event.target.value)}
                    placeholder={t("diskFilterPlaceholder")}
                    type="search"
                    value={diskKeyword}
                  />
                </div>

                <SegmentedControl<DiskSortKey>
                  aria-label={t("diskSortOrder")}
                  onValueChange={(next) => {
                    if (next) setDiskSortBy(next);
                  }}
                  size="sm"
                  value={diskSortBy}
                >
                  <SegmentedControlIndicator />
                  <SegmentedControlItem value="usage">{t("diskSortByUsage")}</SegmentedControlItem>
                  <SegmentedControlItem value="size">{t("diskSortBySize")}</SegmentedControlItem>
                  <SegmentedControlItem value="mount">{t("diskSortByMount")}</SegmentedControlItem>
                </SegmentedControl>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-border/70">
              <ScrollArea className="max-h-[420px]">
                <Table className="text-xs">
                  <TableHeader className="sticky top-0 z-10 bg-muted/80 backdrop-blur-xs">
                    <TableRow className="border-border/70 text-[11px] text-muted-foreground hover:bg-transparent">
                      <TableHead className="h-9 px-3 py-2 text-muted-foreground">
                        {t("mountPath")}
                      </TableHead>
                      <TableHead className="h-9 px-3 py-2 text-muted-foreground">
                        {t("fileSystem")}
                      </TableHead>
                      <TableHead className="h-9 px-3 py-2 whitespace-nowrap text-muted-foreground">
                        {t("type")}
                      </TableHead>
                      <TableHead className="h-9 px-3 py-2 text-right whitespace-nowrap text-muted-foreground">
                        {t("usedTotal")}
                      </TableHead>
                      <TableHead className="h-9 px-3 py-2 text-right whitespace-nowrap text-muted-foreground">
                        {t("available")}
                      </TableHead>
                      <TableHead className="h-9 w-44 px-3 py-2 whitespace-nowrap text-muted-foreground">
                        {t("usage")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {!data || data.disks.length === 0 ? (
                      <TableRow>
                        <TableCell
                          className="px-3 py-8 text-center text-muted-foreground"
                          colSpan={6}
                        >
                          {t("noDiskMountsAvailable")}
                        </TableCell>
                      </TableRow>
                    ) : visibleDisks.length === 0 ? (
                      <TableRow>
                        <TableCell
                          className="px-3 py-8 text-center text-muted-foreground"
                          colSpan={6}
                        >
                          {t("noMatchingDiskMounts")}
                        </TableCell>
                      </TableRow>
                    ) : (
                      visibleDisks.map((disk) => {
                        const diskSeverity = resolveUsageSeverity(disk.usagePercent);
                        return (
                          <TableRow className="hover:bg-muted/30" key={`${disk.mount}:${disk.fs}`}>
                            <TableCell
                              className="max-w-[260px] truncate px-3 py-2.5 font-mono font-medium"
                              title={disk.mount}
                            >
                              {disk.mount}
                            </TableCell>
                            <TableCell
                              className="max-w-[200px] truncate px-3 py-2.5 font-mono text-muted-foreground"
                              title={disk.fs}
                            >
                              {disk.fs}
                            </TableCell>
                            <TableCell className="px-3 py-2.5 whitespace-nowrap">
                              <DictBadge variant="secondary">{disk.type}</DictBadge>
                            </TableCell>
                            <TableCell className="px-3 py-2.5 text-right font-mono whitespace-nowrap tabular-nums">
                              <span>{formatBytes(disk.usedBytes)}</span>
                              <span className="mx-1 text-muted-foreground">/</span>
                              <span className="text-muted-foreground">
                                {formatBytes(disk.sizeBytes)}
                              </span>
                            </TableCell>
                            <TableCell className="px-3 py-2.5 text-right font-mono whitespace-nowrap text-muted-foreground tabular-nums">
                              {formatBytes(disk.availableBytes)}
                            </TableCell>
                            <TableCell
                              aria-label={t("diskUsageValue", {
                                percent: formatPercent(disk.usagePercent),
                              })}
                              className="px-3 py-2.5 whitespace-nowrap"
                            >
                              <div className="flex items-center gap-2.5">
                                <Progress
                                  aria-label={t("diskUsageMount", { mount: disk.mount })}
                                  className={cn(
                                    "w-24 shrink-0 [&_[data-slot=progress-track]]:h-1.5",
                                    resolveProgressIndicatorClass(diskSeverity),
                                  )}
                                  value={Math.min(100, disk.usagePercent)}
                                />
                                <span
                                  className={cn(
                                    "w-12 text-right font-mono font-medium tabular-nums",
                                    resolveSeverityTextClass(diskSeverity),
                                  )}
                                >
                                  {formatPercent(disk.usagePercent)}
                                </span>
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })
                    )}
                  </TableBody>
                </Table>
              </ScrollArea>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
