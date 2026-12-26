import type { EChartsInitFn } from "@tenson/ui/blocks/chart";
import { RadioGroup, RadioGroupItem } from "@tenson/ui/components/radio-group";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { cn } from "@tenson/ui/lib/utils";
import { usePreference } from "@ui-sdk/react/preferences";
import { useId, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { useAdminFormat } from "../../lib/i18n/format";
import { useAdminColorScheme } from "../../lib/layout/color-scheme";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { EChartsPanel } from "../monitor/echarts-panel";
import { type QuotaItem, useQuotaLabels } from "./options";

const days = 30;
const countLabels = {
  "ai.requests": "requestCount",
  "ai.tokens": "tokenCount",
  "eval.judge": "tokenCount",
} as const;

type UsageTrendMetric = QuotaItem["metricCode"] | "estimatedCost";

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
  const groupName = useId();
  const [metricCode, setMetric] = useState<UsageTrendMetric>("ai.requests");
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

  const requestsQuery = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "ai.requests", days } } },
    { refetchInterval: 300_000 },
  );
  const tokensQuery = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "ai.tokens", days } } },
    { refetchInterval: 300_000 },
  );
  const judgeQuery = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "eval.judge", days } } },
    { refetchInterval: 300_000 },
  );
  const costsQuery = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "estimatedCost", days } } },
    { refetchInterval: 300_000 },
  );

  const queryByMetric = {
    "ai.requests": requestsQuery,
    "ai.tokens": tokensQuery,
    "eval.judge": judgeQuery,
    estimatedCost: costsQuery,
  } as const;

  const metricLabel = new Map<UsageTrendMetric, string>([
    ...usageMetrics.map(({ value, label }) => [value, label] as const),
    ["estimatedCost", t("estimatedCost")],
  ]);

  const cards: Array<{
    value: UsageTrendMetric;
    label: string;
    query: typeof requestsQuery;
    display: string | null;
  }> = [
    {
      value: "estimatedCost",
      label: t("estimatedCost"),
      query: costsQuery,
      display: costsQuery.data ? money(costsQuery.data.estimatedCostMicroUsd) : null,
    },
    {
      value: "ai.requests",
      label: metricLabel.get("ai.requests")!,
      query: requestsQuery,
      display: requestsQuery.data ? formatNumber(Number(requestsQuery.data.quantity)) : null,
    },
    {
      value: "ai.tokens",
      label: metricLabel.get("ai.tokens")!,
      query: tokensQuery,
      display: tokensQuery.data ? formatNumber(Number(tokensQuery.data.quantity)) : null,
    },
    {
      value: "eval.judge",
      label: metricLabel.get("eval.judge")!,
      query: judgeQuery,
      display: judgeQuery.data ? formatNumber(Number(judgeQuery.data.quantity)) : null,
    },
  ];

  const query = queryByMetric[metricCode];
  const selectedIndex = Math.max(
    0,
    cards.findIndex((card) => card.value === metricCode),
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
    <div className="space-y-4">
      <RadioGroup
        aria-label={t("metric")}
        className="relative grid-cols-1 gap-px overflow-hidden rounded-xl border border-border/80 bg-border/80 sm:grid-cols-2 lg:grid-cols-4"
        onValueChange={(next) => {
          if (next) setMetric(next as UsageTrendMetric);
        }}
        value={metricCode}
      >
        {cards.map((card) => {
          const selected = card.value === metricCode;
          const inputId = `${groupName}-${card.value}`;
          return (
            <label
              className={cn(
                "relative flex min-w-0 cursor-pointer flex-col items-start gap-1 px-5 py-3.5 text-start transition-colors duration-150 has-focus-visible:z-10 has-focus-visible:ring-2 has-focus-visible:ring-ring/50 has-focus-visible:ring-inset",
                selected ? "bg-muted/35" : "bg-card hover:bg-muted/30",
              )}
              htmlFor={inputId}
              key={card.value}
            >
              <RadioGroupItem
                className="pointer-events-none sr-only absolute size-0 overflow-hidden border-0 p-0 after:hidden"
                id={inputId}
                value={card.value}
              />
              <span
                className={cn(
                  "w-full truncate text-xs transition-colors duration-150",
                  selected ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {card.label}
              </span>
              {card.query.isPending ? (
                <Skeleton aria-hidden className="h-8 w-24 rounded-md" />
              ) : (
                <strong
                  className={cn(
                    "truncate text-2xl font-semibold tracking-tight tabular-nums transition-colors duration-150",
                    selected ? "text-foreground" : "text-foreground/90",
                  )}
                >
                  {card.display ?? "—"}
                </strong>
              )}
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-x-5 bottom-0 h-0.5 rounded-t-full bg-primary transition-opacity duration-150 motion-reduce:transition-none lg:hidden",
                  selected ? "opacity-100" : "opacity-0",
                )}
              />
            </label>
          );
        })}
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 z-20 hidden w-[calc((100%-3px)/4)] px-5 transition-transform duration-200 ease-out motion-reduce:transition-none lg:block"
          style={{ transform: `translateX(calc(${selectedIndex} * (100% + 1px)))` }}
        >
          <span className="block h-0.5 w-full rounded-t-full bg-primary" />
        </span>
      </RadioGroup>

      <section className="space-y-4 rounded-xl border border-border/80 bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-medium">{t("usage")}</h2>
            <p className="text-xs text-muted-foreground">{t("range")}</p>
          </div>
          <span className="rounded-md bg-muted/60 px-2.5 py-1 text-xs font-medium text-foreground">
            {metricLabel.get(metricCode)}
          </span>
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
    </div>
  );
}
