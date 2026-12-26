import { Clock01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { createFileRoute } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@tenson/ui/components/select";
import { toast } from "@tenson/ui/components/toast";
import { cn } from "@tenson/ui/lib/utils";
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { RefreshButton } from "../../../components/feedback/refresh-button";
import {
  type DiskSortKey,
  resolveOverallSeverity,
} from "../../../components/monitor/server-monitor-helpers";
import { useServerCharts } from "../../../components/monitor/server/chart-options";
import { DiskFilesystems } from "../../../components/monitor/server/disk-filesystems";
import {
  SeverityBadge,
  ServerMonitorSkeleton,
  NodeOverview,
} from "../../../components/monitor/server/node-overview";
import { ResourceGauges } from "../../../components/monitor/server/resource-gauges";
import { RuntimeDetails } from "../../../components/monitor/server/runtime-details";
import { SamplingTrend } from "../../../components/monitor/server/sampling-trend";
import { useServerMonitor } from "../../../components/monitor/server/use-server-monitor";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { requirePermission } from "../../../lib/auth/authz";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { SERVER_REFRESH_INTERVAL_OPTIONS, useAdminFormat } from "../../../lib/i18n/format";

export const Route = createFileRoute("/_dashboard/monitor/server")({
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_SERVER_VIEW),
  component: ServerMonitorPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.serverMonitoring") }],
  }),
});

function ServerMonitorPage() {
  const t = useTranslations("operations");
  const { formatNumber } = useAdminFormat();
  const formatPercent = useCallback(
    (value: number) =>
      formatNumber(value / 100, {
        style: "percent",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    [formatNumber],
  );
  const formatDateTime = useAdminDateTime();
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(0);
  const [diskKeyword, setDiskKeyword] = useState("");
  const [diskSortBy, setDiskSortBy] = useState<DiskSortKey>("usage");
  const [copiedHostname, setCopiedHostname] = useState(false);
  const refreshOptions = SERVER_REFRESH_INTERVAL_OPTIONS.map(({ value }) => ({
    value: String(value),
    label: value === 0 ? t("autoRefreshOff") : t("autoRefreshEvery", { seconds: value / 1000 }),
  }));

  const { serverQuery, nodes, data, setSelectedNodeId, trendHistory } =
    useServerMonitor(refreshIntervalMs);
  const overallSeverity = useMemo(() => (data ? resolveOverallSeverity(data) : "healthy"), [data]);
  const { cpuGaugeOption, memoryGaugeOption, trendOption, nodeMemoryBarOption } = useServerCharts(
    data,
    trendHistory,
    formatPercent,
  );
  const handleCopyHostname = async () => {
    const hostname = data?.host.hostname;
    if (!hostname) return;
    try {
      await navigator.clipboard.writeText(hostname);
      setCopiedHostname(true);
      toast.success(t("hostnameCopied", { hostname }));
      window.setTimeout(() => setCopiedHostname(false), 1800);
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  return (
    <div className="mx-auto w-full space-y-5 py-6">
      {/* Header & Live Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight">{t("serverMonitoring")}</h1>
            {data ? <SeverityBadge severity={overallSeverity} /> : null}
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t("serverSampling", { time: data ? formatDateTime(data.collectedAt) : "-" })}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select<string>
            items={refreshOptions}
            onValueChange={(next) => {
              if (next !== null) {
                setRefreshIntervalMs(Number(next));
              }
            }}
            value={String(refreshIntervalMs)}
          >
            <SelectTrigger
              aria-label={t("autoRefreshInterval")}
              className="gap-1.5 text-xs"
              size="sm"
            >
              <HugeiconsIcon
                className={cn(
                  "shrink-0",
                  refreshIntervalMs > 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-muted-foreground",
                )}
                icon={Clock01Icon}
                size={14}
                strokeWidth={1.8}
              />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {refreshOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <RefreshButton
            onRefresh={() => serverQuery.refetch()}
            refreshing={serverQuery.isFetching}
          />
        </div>
      </div>

      {serverQuery.isError ? (
        <QueryErrorAlert
          message={t("serverMetricsLoadFailed")}
          onRetry={() => void serverQuery.refetch()}
        />
      ) : null}

      {nodes?.length ? (
        <ul className="flex flex-wrap gap-2">
          {nodes.map((node) => (
            <li key={node.id}>
              <Button
                aria-pressed={data?.id === node.id}
                onClick={() => setSelectedNodeId(node.id)}
                size="sm"
                type="button"
                variant={data?.id === node.id ? "secondary" : "outline"}
              >
                <span>{t(node.role === "api" ? "serverNodeApi" : "serverNodeWorker")}</span>
                <span className="font-mono text-xs">
                  {node.host.hostname} / {node.nodeProcess.pid}
                </span>
                <DictBadge variant={node.state === "running" ? "success" : "warning"}>
                  {t(node.state === "running" ? "serverNodeRunning" : "serverNodeDraining")}
                </DictBadge>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {serverQuery.isPending && !data ? (
        <ServerMonitorSkeleton />
      ) : !data ? (
        !serverQuery.isError && (
          <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
            {t("serverNodesEmpty")}
          </p>
        )
      ) : (
        <>
          <NodeOverview data={data} formatPercent={formatPercent} />
          <ResourceGauges
            data={data}
            formatPercent={formatPercent}
            cpuGaugeOption={cpuGaugeOption}
            memoryGaugeOption={memoryGaugeOption}
          />
          {trendHistory.length >= 2 ? (
            <SamplingTrend trendHistory={trendHistory} trendOption={trendOption} />
          ) : null}
          <RuntimeDetails
            data={data}
            formatPercent={formatPercent}
            nodeMemoryBarOption={nodeMemoryBarOption}
            copiedHostname={copiedHostname}
            handleCopyHostname={handleCopyHostname}
          />
          <DiskFilesystems
            data={data}
            formatPercent={formatPercent}
            diskKeyword={diskKeyword}
            setDiskKeyword={setDiskKeyword}
            diskSortBy={diskSortBy}
            setDiskSortBy={setDiskSortBy}
          />
        </>
      )}
    </div>
  );
}
