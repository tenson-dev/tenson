import type { EChartsInitFn } from "@tenson/ui/blocks/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { usePreference } from "@ui-sdk/react/preferences";
import { useState } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminColorScheme } from "../../lib/color-scheme";
import { useAdminFormat } from "../../lib/format";
import { EChartsPanel } from "../monitor/echarts-panel";
import { QueryErrorAlert } from "../query-error-alert";
import { type QuotaItem, useQuotaLabels } from "./options";

const days = 30;
const countLabels = {
  "ai.requests": "requestCount",
  "ai.tokens": "tokenCount",
  "eval.judge": "tokenCount",
} as const;

function getUsageChartPalette(isDark: boolean) {
  return isDark
    ? {
        axisLabel: "#94a3b8",
        axisLine: "rgba(148, 163, 184, 0.2)",
        splitLine: "rgba(148, 163, 184, 0.14)",
        pointer: "rgba(148, 163, 184, 0.35)",
        tooltipBg: "#0f172a",
        tooltipBorder: "rgba(148, 163, 184, 0.24)",
        tooltipText: "#f1f5f9",
        symbolBorder: "#0f172a",
        series: ["#60a5fa", "#38bdf8", "#34d399", "#a78bfa", "#fbbf24", "#f472b6"],
      }
    : {
        axisLabel: "#64748b",
        axisLine: "rgba(148, 163, 184, 0.28)",
        splitLine: "rgba(148, 163, 184, 0.2)",
        pointer: "rgba(100, 116, 139, 0.32)",
        tooltipBg: "#ffffff",
        tooltipBorder: "rgba(148, 163, 184, 0.28)",
        tooltipText: "#0f172a",
        symbolBorder: "#ffffff",
        series: ["#2563eb", "#0ea5e9", "#10b981", "#8b5cf6", "#f59e0b", "#ec4899"],
      };
}

function hexToRgba(hex: string, alpha: number) {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function DepartmentUsage({ initChart }: { initChart?: EChartsInitFn }) {
  const t = useTranslations("metering");
  const { dateTime } = useFormatter();
  const { formatNumber } = useAdminFormat();
  const { resolved } = usePreference(useAdminColorScheme());
  const palette = getUsageChartPalette(resolved === "dark");
  const { metricOptions: usageMetrics } = useQuotaLabels();
  const metricOptions = [
    ...usageMetrics,
    { value: "estimatedCost" as const, label: t("estimatedCost") },
  ];
  type Trend = QuotaItem["metricCode"] | "estimatedCost";
  const [metricCode, setMetric] = useState<Trend>("ai.requests");
  const costTrend = metricCode === "estimatedCost";
  const currency = new Intl.NumberFormat(useLocale(), {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 6,
  });
  // Intl accepts decimal strings, so the ledger total never goes through a JS double.
  function money(micros: string | number) {
    return currency.format(`${micros}e-6` as Intl.StringNumericLiteral);
  }
  const costs = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "estimatedCost", days } } },
    { refetchInterval: 300_000 },
  );
  const query = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode, days } } },
    { refetchInterval: 300_000 },
  );

  function quantity(value: number) {
    if (metricCode === "estimatedCost") return money(value);
    return t(countLabels[metricCode], { count: value });
  }

  const items = query.data?.items ?? [];
  const showArea = items.length <= 3;
  const end = query.data && Date.parse(query.data.throughDay);
  const dates =
    end === undefined
      ? []
      : Array.from({ length: days }, (_, i) => new Date(end - (days - i - 1) * 86_400_000));
  const deptLabels = items.map((item) => item.deptName ?? t("unknown"));
  const names = items.map(
    (item, index) =>
      `${deptLabels[index]}: ${costTrend ? money(item.estimatedCostMicroUsd) : quantity(Number(item.quantity))}`,
  );
  const legendBySeriesName = new Map(deptLabels.map((label, index) => [label, names[index]!]));

  return (
    <section className="space-y-4 rounded-xl border border-border/80 bg-card p-5">
      {costs.isError && !costTrend ? (
        <QueryErrorAlert message={t("costFailed")} onRetry={() => void costs.refetch()} />
      ) : costs.data ? (
        <div className="w-fit rounded-xl border bg-muted/30 px-4 py-3">
          <p className="text-xs text-muted-foreground">{t("costTotal")}</p>
          <strong className="text-2xl font-semibold tabular-nums">
            {money(costs.data.estimatedCostMicroUsd)}
          </strong>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">{t("usage")}</h2>
          <p className="text-xs text-muted-foreground">{t("range")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {!costTrend && items.length > 0 && (
            <strong className="rounded-md bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground tabular-nums">
              {t("total", { count: quantity(Number(query.data?.quantity)) })}
            </strong>
          )}
          <Select<Trend>
            items={metricOptions}
            onValueChange={(next) => {
              if (next) setMetric(next);
            }}
            value={metricCode}
          >
            <SelectTrigger aria-label={t("metric")} className="h-8 min-w-40 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {metricOptions.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {query.isError ? (
        <QueryErrorAlert message={t("usageFailed")} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <Skeleton aria-label={t("loading")} className="h-64 w-full rounded-lg" />
      ) : !items.length ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <EChartsPanel
          ariaLabel={names.join("; ")}
          height={256}
          initChart={initChart}
          option={{
            color: palette.series,
            grid: { left: 4, right: 14, top: 40, bottom: 8, containLabel: true },
            legend: {
              type: "scroll",
              top: 0,
              left: 0,
              icon: "roundRect",
              itemWidth: 10,
              itemHeight: 10,
              itemGap: 16,
              textStyle: { color: palette.axisLabel, fontSize: 12 },
              pageTextStyle: { color: palette.axisLabel, fontSize: 11 },
              formatter: (name: string) =>
                items.length > 1 ? (legendBySeriesName.get(name) ?? name) : name,
            },
            tooltip: {
              trigger: "axis",
              renderMode: "richText",
              backgroundColor: palette.tooltipBg,
              borderColor: palette.tooltipBorder,
              borderWidth: 1,
              padding: [10, 12],
              textStyle: { color: palette.tooltipText, fontSize: 12 },
              axisPointer: {
                type: "line",
                lineStyle: { color: palette.pointer, type: "dashed", width: 1 },
              },
              valueFormatter: quantity,
            },
            xAxis: {
              type: "category",
              boundaryGap: false,
              axisLine: { lineStyle: { color: palette.axisLine } },
              axisTick: { show: false },
              axisLabel: {
                color: palette.axisLabel,
                fontSize: 11,
                margin: 12,
                hideOverlap: true,
              },
              data: dates.map((date) =>
                dateTime(date, { timeZone: "UTC", month: "short", day: "numeric" }),
              ),
            },
            yAxis: {
              type: "value",
              min: 0,
              minInterval: 1,
              axisLine: { show: false },
              axisTick: { show: false },
              axisLabel: {
                color: palette.axisLabel,
                fontSize: 11,
                margin: 10,
                formatter: (value: number) => (costTrend ? money(value) : formatNumber(value)),
              },
              splitLine: {
                lineStyle: { color: palette.splitLine, type: "dashed" },
              },
            },
            series: items.map((item, index) => {
              const lineColor = palette.series[index % palette.series.length]!;
              return {
                id: String(item.deptId),
                name: deptLabels[index],
                type: "line",
                smooth: 0.3,
                smoothMonotone: "x",
                showSymbol: false,
                symbol: "circle",
                symbolSize: 6,
                lineStyle: { width: 2, cap: "round", join: "round", color: lineColor },
                itemStyle: {
                  color: lineColor,
                  borderColor: palette.symbolBorder,
                  borderWidth: 1.5,
                },
                emphasis: {
                  focus: "series",
                  scale: 1.35,
                  lineStyle: { width: 2.5 },
                },
                areaStyle: showArea
                  ? {
                      color: {
                        type: "linear",
                        x: 0,
                        y: 0,
                        x2: 0,
                        y2: 1,
                        colorStops: [
                          {
                            offset: 0,
                            color: hexToRgba(lineColor, resolved === "dark" ? 0.24 : 0.16),
                          },
                          { offset: 1, color: hexToRgba(lineColor, 0) },
                        ],
                      },
                    }
                  : undefined,
                data: dates.map((date) =>
                  Number(
                    (costTrend ? item.dailyEstimatedCostMicroUsd : item.daily)[
                      date.toISOString().slice(0, 10)
                    ] ?? 0,
                  ),
                ),
              };
            }),
          }}
        />
      )}
    </section>
  );
}
