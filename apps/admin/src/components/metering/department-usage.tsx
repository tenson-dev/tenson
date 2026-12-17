import type { EChartsInitFn } from "@workspace/ui/blocks/chart";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminFormat } from "../../lib/format";
import { EChartsPanel } from "../monitor/echarts-panel";
import { QueryErrorAlert } from "../query-error-alert";
import { type QuotaItem, useQuotaLabels } from "./options";

const days = 30;
const countLabels = {
  "api.requests": "requestCount",
  "ai.requests": "requestCount",
  "ai.tokens": "tokenCount",
  "eval.judge": "evaluationCount",
  "export.rows": "rowCount",
} as const;

export function DepartmentUsage({ initChart }: { initChart?: EChartsInitFn }) {
  const t = useTranslations("metering");
  const { dateTime } = useFormatter();
  const { formatBytes, formatNumber } = useAdminFormat();
  const { metricOptions } = useQuotaLabels();
  const [metricCode, setMetric] = useState<QuotaItem["metricCode"]>("api.requests");
  const query = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode, days } } },
    { refetchInterval: 300_000 },
  );
  const storage = metricCode === "storage.bytes";
  function quantity(value: number) {
    if (metricCode === "storage.bytes")
      return (value < 0 ? "−" : "") + formatBytes(Math.abs(value));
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
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">{t("usage")}</h2>
          <p className="text-xs text-muted-foreground">{t("range")}</p>
        </div>
        <Select<QuotaItem["metricCode"]>
          items={metricOptions}
          value={metricCode}
          onValueChange={(next) => {
            if (next) setMetric(next);
          }}
        >
          <SelectTrigger aria-label={t("metric")}>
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
        {!!items.length && (
          <strong className="tabular-nums">
            {t(storage ? "netChange" : "total", { count: quantity(Number(query.data?.quantity)) })}
          </strong>
        )}
      </div>
      {query.isError ? (
        <QueryErrorAlert message={t("usageFailed")} onRetry={() => void query.refetch()} />
      ) : !items.length ? (
        <p className="text-sm text-muted-foreground">{t(query.isPending ? "loading" : "empty")}</p>
      ) : (
        <EChartsPanel
          initChart={initChart}
          ariaLabel={names.join("; ")}
          option={{
            grid: { left: 12, right: 12, top: 44, bottom: 8, containLabel: true },
            legend: { type: "scroll" },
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
                formatter: (value: number) => (storage ? quantity(value) : formatNumber(value)),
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
