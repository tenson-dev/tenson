import { createFileRoute } from "@tanstack/react-router";
import { usePreference } from "@ui-sdk/react/preferences";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import type { EChartsCoreOption } from "@workspace/ui/components/chart";
import { DictBadge } from "@workspace/ui/components/dict-badge";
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
import { useMemo, useState } from "react";

import { EChartsPanel } from "../../../components/monitor/echarts-panel";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminColorScheme } from "../../../lib/color-scheme";
import { formatDateTime } from "../../../lib/date";
import {
  formatBytes,
  formatDuration,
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
): EChartsCoreOption {
  return {
    tooltip: { formatter: `{b}: {c}%` },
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
          formatter: "{value}%",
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
});

function ServerMonitorPage() {
  const { resolved } = usePreference(useAdminColorScheme());
  const chartPalette = useMemo(() => getMonitorChartPalette(resolved === "dark"), [resolved]);
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(0);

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
        "CPU 使用率",
        data?.cpu.usagePercent ?? 0,
        resolveUsageAccent(data?.cpu.usagePercent ?? 0),
        chartPalette,
      ),
    [chartPalette, data?.cpu.usagePercent],
  );

  const memoryGaugeOption = useMemo(
    () =>
      buildGaugeOption(
        "内存使用率",
        data?.memory.usagePercent ?? 0,
        resolveUsageAccent(data?.memory.usagePercent ?? 0),
        chartPalette,
      ),
    [chartPalette, data?.memory.usagePercent],
  );

  const nodeMemoryBarOption = useMemo<EChartsCoreOption>(() => {
    const proc = data?.nodeProcess;
    const toMb = (bytes: number) => Number((bytes / (1024 * 1024)).toFixed(2));
    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (value: unknown) => `${String(value)} MB`,
      },
      grid: { left: 16, right: 20, top: 18, bottom: 26, containLabel: true },
      xAxis: {
        type: "category",
        data: ["RSS", "Heap Total", "Heap Used", "External"],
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
  }, [chartPalette, data?.nodeProcess]);

  return (
    <div className="mx-auto w-full space-y-5 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">服务监控</h1>
            {data ? (
              <DictBadge variant={data.cached ? "secondary" : "success"}>
                {data.cached ? "节流缓存" : "实时采样"}
              </DictBadge>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            基于 systeminformation 节流采集 API 节点宿主机 CPU、内存、磁盘与 Node.js
            进程运行态指标；最近采样：{data ? formatDateTime(data.collectedAt) : "-"}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select<string>
            items={SERVER_REFRESH_INTERVAL_OPTIONS.map((opt) => ({
              value: String(opt.value),
              label: opt.label,
            }))}
            onValueChange={(next) => {
              if (next !== null) {
                setRefreshIntervalMs(Number(next));
              }
            }}
            value={String(refreshIntervalMs)}
          >
            <SelectTrigger aria-label="自动刷新间隔" className="text-xs" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SERVER_REFRESH_INTERVAL_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={String(opt.value)}>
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
            {serverQuery.isFetching ? "采集中..." : "手动刷新"}
          </Button>
        </div>
      </div>

      {serverQuery.isError ? (
        <QueryErrorAlert
          message="采集服务器监控指标失败，请稍后重试。"
          onRetry={() => void serverQuery.refetch()}
        />
      ) : null}

      {/* Top row: CPU & Memory Gauges */}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">宿主机 CPU 负载</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {data ? `${data.cpu.cores} 逻辑核 / ${data.cpu.physicalCores} 物理核` : "-"}
            </span>
          </div>
          <EChartsPanel ariaLabel="宿主机 CPU 使用率仪表盘" height={220} option={cpuGaugeOption} />
          <div className="grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
            <div>
              <div className="text-[11px] text-muted-foreground">用户态</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? `${data.cpu.userPercent}%` : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">内核态</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? `${data.cpu.systemPercent}%` : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">Load Avg (1/5/15m)</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? data.cpu.loadAvg.join(" / ") : "-"}
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-xl border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">宿主机内存占用</h2>
            <span className="font-mono text-xs text-muted-foreground">
              {data
                ? `${formatBytes(data.memory.usedBytes)} / ${formatBytes(data.memory.totalBytes)}`
                : "-"}
            </span>
          </div>
          <EChartsPanel
            ariaLabel="宿主机内存使用率仪表盘"
            height={220}
            option={memoryGaugeOption}
          />
          <div className="grid grid-cols-3 gap-2 border-t pt-3 text-center text-xs">
            <div>
              <div className="text-[11px] text-muted-foreground">总内存</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatBytes(data.memory.totalBytes) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">已使用</div>
              <div className="mt-0.5 font-mono font-medium">
                {data ? formatBytes(data.memory.usedBytes) : "-"}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-muted-foreground">可用内存</div>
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
            <h2 className="text-sm font-semibold">Node.js 进程内存分布</h2>
            <span className="font-mono text-xs text-muted-foreground">
              堆使用率 {data ? `${data.nodeProcess.heapUsagePercent}%` : "-"}
            </span>
          </div>
          <EChartsPanel
            ariaLabel="Node.js 进程内存分布柱状图"
            height={220}
            option={nodeMemoryBarOption}
          />
        </section>

        <section className="space-y-3 rounded-xl border bg-card p-5 shadow-xs">
          <h2 className="text-sm font-semibold">节点与进程运行信息</h2>
          <dl className="grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">主机名</dt>
              <dd className="mt-0.5 truncate font-mono font-medium">
                {data?.host.hostname ?? "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">操作系统 / 架构</dt>
              <dd className="mt-0.5 truncate font-mono font-medium">
                {data ? `${data.host.distro} (${data.host.arch})` : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">CPU 型号</dt>
              <dd className="mt-0.5 truncate font-medium" title={data?.cpu.brand}>
                {data?.cpu.brand ?? "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">Node.js 版本 / PID</dt>
              <dd className="mt-0.5 font-mono font-medium">
                {data ? `${data.nodeProcess.version} (PID ${data.nodeProcess.pid})` : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">宿主机运行时长</dt>
              <dd className="mt-0.5 font-medium">
                {data ? formatDuration(data.host.uptimeSeconds) : "-"}
              </dd>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3">
              <dt className="text-[11px] text-muted-foreground">API 进程运行时长</dt>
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
          <h2 className="text-sm font-semibold">磁盘文件系统占用</h2>
          <span className="text-xs text-muted-foreground">
            共 {data?.disks.length ?? 0} 个挂载点
          </span>
        </div>

        <div className="overflow-hidden rounded-lg border border-border/70">
          <Table className="text-xs">
            <TableHeader>
              <TableRow className="border-border/70 bg-muted/40 text-[11px] text-muted-foreground hover:bg-muted/40">
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">挂载路径</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">文件系统</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">类型</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">已用 / 总容量</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">可用容量</TableHead>
                <TableHead className="h-8 px-3 py-2 text-muted-foreground">使用率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data || data.disks.length === 0 ? (
                <TableRow>
                  <TableCell className="px-3 py-6 text-center text-muted-foreground" colSpan={6}>
                    {serverQuery.isPending ? "正在采集磁盘分区信息..." : "暂无可用磁盘挂载信息"}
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
                    <TableCell aria-label={`使用率 ${disk.usagePercent}%`} className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.min(100, disk.usagePercent)}%`,
                              backgroundColor: resolveUsageAccent(disk.usagePercent),
                            }}
                          />
                        </div>
                        <span className="font-mono font-medium">{disk.usagePercent}%</span>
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
