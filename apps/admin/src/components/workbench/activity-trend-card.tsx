import type { ApiComponents } from "@tenson/api-client";
import { Chart, type ChartProps } from "@tenson/ui/blocks/chart";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { usePreference } from "@ui-sdk/react/preferences";
import { useMemo } from "react";
import { useTranslations } from "use-intl";

import { useAdminColorScheme } from "../../lib/layout/color-scheme";

type TrendPoint = ApiComponents["schemas"]["DashboardOverviewResponse"]["trend"][number];

export function ActivityTrendCard({
  days,
  onDaysChange,
  trend,
  loading,
}: {
  days: "7" | "30";
  onDaysChange: (next: "7" | "30") => void;
  trend: readonly TrendPoint[];
  loading: boolean;
}) {
  const t = useTranslations("workbench");
  const colorScheme = useAdminColorScheme();
  const { resolved } = usePreference(colorScheme);
  const isDark = resolved === "dark";

  const option = useMemo<ChartProps["option"]>(() => {
    const dates = trend.map((point) => point.date.slice(5));
    const series: Array<Record<string, unknown>> = [];

    if (trend.some((point) => point.agentRuns !== null)) {
      series.push({
        name: t("trendSeriesAgentRuns"),
        type: "line",
        smooth: true,
        showSymbol: false,
        data: trend.map((point) => point.agentRuns ?? 0),
        lineStyle: { width: 2, color: "#6366f1" },
        itemStyle: { color: "#6366f1" },
        areaStyle: { color: isDark ? "rgba(99, 102, 241, 0.16)" : "rgba(99, 102, 241, 0.1)" },
      });
    }
    if (trend.some((point) => point.audits !== null)) {
      series.push({
        name: t("trendSeriesAudits"),
        type: "line",
        smooth: true,
        showSymbol: false,
        data: trend.map((point) => point.audits ?? 0),
        lineStyle: { width: 2, color: "#0ea5e9" },
        itemStyle: { color: "#0ea5e9" },
        areaStyle: { color: isDark ? "rgba(14, 165, 233, 0.14)" : "rgba(14, 165, 233, 0.08)" },
      });
    }
    if (trend.some((point) => point.logins !== null)) {
      series.push({
        name: t("trendSeriesLogins"),
        type: "line",
        smooth: true,
        showSymbol: false,
        data: trend.map((point) => point.logins ?? 0),
        lineStyle: { width: 2, color: "#10b981" },
        itemStyle: { color: "#10b981" },
      });
    }

    const mutedText = isDark ? "#a1a1aa" : "#71717a";
    const splitLine = isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)";

    return {
      tooltip: { trigger: "axis" },
      legend: {
        top: 0,
        left: 0,
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: mutedText, fontSize: 12 },
      },
      grid: { left: 8, right: 12, top: 36, bottom: 4, containLabel: true },
      xAxis: {
        type: "category",
        boundaryGap: false,
        data: dates,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        minInterval: 1,
        axisLabel: { color: mutedText, fontSize: 11 },
        splitLine: { lineStyle: { color: splitLine } },
      },
      series,
    };
  }, [isDark, t, trend]);

  return (
    <section className="space-y-4 rounded-xl border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {t("trendTitle")}
          </h2>
          <p className="text-xs text-muted-foreground">{t("trendSubtitle")}</p>
        </div>
        <SegmentedControl<"7" | "30">
          aria-label={t("trendRangeLabel")}
          onValueChange={(next) => {
            if (next === "7" || next === "30") onDaysChange(next);
          }}
          size="sm"
          value={days}
        >
          <SegmentedControlIndicator />
          <SegmentedControlItem value="7">{t("trend7d")}</SegmentedControlItem>
          <SegmentedControlItem value="30">{t("trend30d")}</SegmentedControlItem>
        </SegmentedControl>
      </div>

      {loading ? (
        <Skeleton className="h-60 w-full rounded-lg" />
      ) : (
        <Chart
          ariaLabel={t("trendTitle")}
          height={240}
          option={option}
          theme={isDark ? "dark" : "light"}
        />
      )}
    </section>
  );
}
