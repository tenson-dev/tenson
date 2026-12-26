import { Activity01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { EChartsCoreOption } from "@tenson/ui/blocks/chart";
import { useTranslations } from "use-intl";

import { EChartsPanel } from "../echarts-panel";
import type { MonitorTrendSample } from "../server-monitor-helpers";

export function SamplingTrend({
  trendHistory,
  trendOption,
}: {
  trendHistory: MonitorTrendSample[];
  trendOption: EChartsCoreOption;
}) {
  const t = useTranslations("operations");
  return (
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
      <EChartsPanel ariaLabel={t("sessionSamplingTrendChart")} height={180} option={trendOption} />
    </section>
  );
}
