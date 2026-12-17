import type { EChartsInitFn } from "@workspace/ui/blocks/chart";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api";
import { useAdminFormat } from "../../lib/format";
import { EChartsPanel } from "../monitor/echarts-panel";
import { QueryErrorAlert } from "../query-error-alert";

export function DepartmentUsage({ initChart }: { initChart?: EChartsInitFn }) {
  const t = useTranslations("metering");
  const { formatNumber } = useAdminFormat();
  const query = $api.useQuery(
    "get",
    "/api/metering/usage",
    { params: { query: { metricCode: "api.requests", days: 30 } } },
    { refetchInterval: 300_000 },
  );
  const items = query.data?.items ?? [];
  const names = items.map((item) => item.deptName ?? t("unknown"));
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">{t("usage")}</h2>
          <p className="text-xs text-muted-foreground">{t("range")}</p>
        </div>
        {!!items.length && (
          <strong className="tabular-nums">
            {t("total", { count: formatNumber(Number(query.data?.quantity)) })}
          </strong>
        )}
      </div>
      {query.isError ? (
        <QueryErrorAlert message={t("usageFailed")} onRetry={() => void query.refetch()} />
      ) : !items.length ? (
        <p className="text-sm text-muted-foreground">{t(query.isPending ? "loading" : "empty")}</p>
      ) : (
        <ScrollArea className="max-h-80">
          <EChartsPanel
            initChart={initChart}
            height={Math.max(100, items.length * 38 + 32)}
            ariaLabel={items
              .map((item, index) => `${names[index]}: ${formatNumber(Number(item.quantity))}`)
              .join("; ")}
            option={{
              grid: { left: 124, right: 80, top: 4, bottom: 4 },
              tooltip: { trigger: "axis", renderMode: "richText" },
              xAxis: { type: "value", minInterval: 1, show: false },
              yAxis: {
                type: "category",
                inverse: true,
                data: names,
                axisLabel: { width: 110, overflow: "truncate" },
              },
              series: [
                {
                  type: "bar",
                  barMaxWidth: 20,
                  data: items.map((item) => Number(item.quantity)),
                  label: {
                    show: true,
                    position: "right",
                    formatter: ({ value }: { value: number }) => formatNumber(value),
                  },
                },
              ],
            }}
          />
        </ScrollArea>
      )}
    </section>
  );
}
