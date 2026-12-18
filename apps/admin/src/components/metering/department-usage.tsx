import type { EChartsInitFn } from "@workspace/ui/blocks/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { Skeleton } from "@workspace/ui/components/skeleton";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";

import { $api } from "../../lib/api";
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

export function DepartmentUsage({ initChart }: { initChart?: EChartsInitFn }) {
  const t = useTranslations("metering");
  const { dateTime } = useFormatter();
  const { formatNumber } = useAdminFormat();
  const { metricOptions } = useQuotaLabels();
  const [metricCode, setMetric] = useState<QuotaItem["metricCode"]>("ai.requests");
  const query = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode, days } } },
    { refetchInterval: 300_000 },
  );

  function quantity(value: number) {
    return t(countLabels[metricCode], { count: value });
  }

  const items = query.data?.items ?? [];
  const end = query.data && Date.parse(query.data.throughDay);
  const dates =
    end === undefined
      ? []
      : Array.from({ length: days }, (_, i) => new Date(end - (days - i - 1) * 86_400_000));
  const names = items.map(
    (item) => `${item.deptName ?? t("unknown")}: ${quantity(Number(item.quantity))}`,
  );

  return (
    <section className="space-y-4 rounded-xl border border-border/80 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h2 className="text-sm font-medium">{t("usage")}</h2>
          <p className="text-xs text-muted-foreground">{t("range")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {items.length > 0 && (
            <strong className="text-sm tabular-nums">
              {t("total", { count: quantity(Number(query.data?.quantity)) })}
            </strong>
          )}
          <Select<QuotaItem["metricCode"]>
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
        <p className="py-8 text-center text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <EChartsPanel
          ariaLabel={names.join("; ")}
          initChart={initChart}
          option={{
            grid: { left: 12, right: 12, top: 48, bottom: 12, containLabel: true },
            legend: { type: "scroll", top: 0 },
            tooltip: { trigger: "axis", renderMode: "richText", valueFormatter: quantity },
            xAxis: {
              type: "category",
              data: dates.map((date) =>
                dateTime(date, { timeZone: "UTC", month: "short", day: "numeric" }),
              ),
            },
            yAxis: {
              type: "value",
              minInterval: 1,
              axisLabel: {
                formatter: (value: number) => formatNumber(value),
              },
            },
            series: items.map((item, index) => ({
              id: String(item.deptId),
              name: names[index],
              type: "line",
              showSymbol: false,
              data: dates.map((date) => Number(item.daily[date.toISOString().slice(0, 10)] ?? 0)),
            })),
          }}
        />
      )}
    </section>
  );
}
