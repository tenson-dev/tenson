import {
  Copy01Icon,
  Layers01Icon,
  ServerStack01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { EChartsCoreOption } from "@tenson/ui/blocks/chart";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { useTranslations } from "use-intl";

import { useAdminFormat } from "../../../lib/i18n/format";
import { EChartsPanel } from "../echarts-panel";
import { resolveSeverityBadgeVariant, resolveUsageSeverity } from "../server-monitor-helpers";
import type { ServerNode } from "./use-server-monitor";

export function RuntimeDetails({
  data,
  formatPercent,
  nodeMemoryBarOption,
  copiedHostname,
  handleCopyHostname,
}: {
  data: ServerNode;
  formatPercent: (value: number) => string;
  nodeMemoryBarOption: EChartsCoreOption;
  copiedHostname: boolean;
  handleCopyHostname: () => Promise<void>;
}) {
  const t = useTranslations("operations");
  const { formatBytes, formatDuration } = useAdminFormat();
  const heapSeverity = resolveUsageSeverity(data?.nodeProcess.heapUsagePercent ?? 0);
  return (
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
                data ? `${data.host.distro} ${data.host.release} (${data.host.arch})` : undefined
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
  );
}
