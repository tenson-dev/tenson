import type { EChartsCoreOption } from "@tenson/ui/blocks/chart";
import { usePreference } from "@ui-sdk/react/preferences";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import { useAdminColorScheme } from "../../../lib/layout/color-scheme";
import { type MonitorTrendSample, resolveUsageAccent } from "../server-monitor-helpers";
import type { ServerNode } from "./use-server-monitor";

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

export function useServerCharts(
  data: ServerNode | undefined,
  trendHistory: MonitorTrendSample[],
  formatPercent: (value: number) => string,
) {
  const { formatNumber } = useAdminFormat();
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const { resolved } = usePreference(useAdminColorScheme());
  const chartPalette = useMemo(() => getMonitorChartPalette(resolved === "dark"), [resolved]);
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
      // 双栏卡片变窄时按图表实际宽度收紧五个类目的标签，提示框仍使用完整类目名。
      media: [
        { query: { maxWidth: 399 }, option: { xAxis: { axisLabel: { width: 56 } } } },
        { query: { maxWidth: 349 }, option: { xAxis: { axisLabel: { width: 44 } } } },
        { option: { xAxis: { axisLabel: { width: 68 } } } },
      ],
      xAxis: {
        type: "category",
        data: [t("rss"), t("heapTotal"), t("heapUsed"), t("externalMemory"), t("arrayBuffers")],
        axisLabel: {
          color: chartPalette.axisLabel,
          fontSize: 11,
          interval: 0,
          overflow: "truncate",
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

  return { cpuGaugeOption, memoryGaugeOption, trendOption, nodeMemoryBarOption };
}
