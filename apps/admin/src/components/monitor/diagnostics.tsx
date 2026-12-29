import { Audit01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useQueryClient } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { createActionsColumn, type DataTableColumnDefList } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../lib/api/query-keys";
import { useAdminDateTime } from "../../lib/i18n/date";
import { useAdminFormat } from "../../lib/i18n/format";
import { defineTableSearch } from "../../lib/table/table-search";
import { Can } from "../auth/can";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { RefreshButton } from "../feedback/refresh-button";
import { AdminPage, ServerDataTable } from "../table/server-data-table";
import { DiagnosticDownload } from "./diagnostic-download";
import {
  type Inspection,
  inspectionPollInterval,
  InspectionSheet,
  InspectionStatus,
  InspectionSummary,
} from "./inspection-report";

export const inspectionSearch = defineTableSearch({});
const historyPath = "/api/monitor/diagnostics/storage-inspections";
const probes = ["db", "redis", "s3", "clamav"] as const;
const healthVariants = {
  ok: "success",
  error: "destructive",
  not_configured: "secondary",
} as const;

function HealthOverview({ health }: { health: ApiComponents["schemas"]["DiagnosticHealth"] }) {
  const t = useTranslations("diagnostics");
  const { formatNumber } = useAdminFormat();
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {probes.map((name) => {
        const { status, latencyMs } = health[name];
        return (
          <div
            key={name}
            className="grid grid-cols-[1fr_auto] items-center gap-2 rounded-xl border bg-card p-4 shadow-xs"
          >
            <dt className="text-sm font-medium">{t(name)}</dt>
            <dd>
              <DictBadge variant={healthVariants[status]}>{t(status)}</DictBadge>
            </dd>
            <dd className="col-span-2 text-xs text-muted-foreground tabular-nums">
              {t("latency", {
                value:
                  latencyMs === null
                    ? "-"
                    : formatNumber(latencyMs, { style: "unit", unit: "millisecond" }),
              })}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// History is newest first. Share the table's query cache, but always start the summary
// at page one and continue only if the whole page consists of failed or unfinished runs.
function LatestCompleted({
  page = 1,
  tablePage,
  pageSize,
}: {
  page?: number;
  tablePage: number;
  pageSize: number;
}) {
  const t = useTranslations("diagnostics");
  const formatDateTime = useAdminDateTime();
  const history = $api.useQuery(
    "get",
    historyPath,
    { params: { query: { page, pageSize } } },
    {
      refetchInterval: ({ state }) =>
        page === 1 && state.status === "success" && inspectionPollInterval(state.data?.items[0]),
    },
  );
  if (history.isPending) return <Skeleton className="h-28" />;
  if (history.isError && page === tablePage) return null;
  if (history.isError)
    return <QueryErrorAlert message={t("summaryFailed")} onRetry={() => void history.refetch()} />;
  const report = history.data.items.find((item) => item.status === "completed");
  if (!report) {
    return page * pageSize < history.data.total ? (
      <LatestCompleted page={page + 1} tablePage={tablePage} pageSize={pageSize} />
    ) : (
      <p className="text-sm text-muted-foreground">{t("noCompleted")}</p>
    );
  }
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        {t("latest", { time: formatDateTime(report.finishedAt) })}
      </h3>
      <InspectionSummary report={report} />
    </div>
  );
}

function useHistoryColumns(onView: (id: string) => void): DataTableColumnDefList<Inspection> {
  const t = useTranslations("diagnostics");
  const formatDateTime = useAdminDateTime();
  const { formatNumber, formatBytes } = useAdminFormat();
  return [
    {
      accessorKey: "status",
      header: t("status"),
      size: 100,
      cell: ({ row }) => <InspectionStatus status={row.original.status} />,
    },
    {
      accessorKey: "createdAt",
      header: t("created"),
      size: 164,
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: "finishedAt",
      header: t("finished"),
      size: 164,
      cell: ({ row }) => formatDateTime(row.original.finishedAt),
    },
    {
      id: "orphanCount",
      header: t("orphan"),
      size: 104,
      cell: ({ row }) =>
        row.original.summary ? formatNumber(row.original.summary.orphan.count) : "-",
    },
    {
      id: "orphanBytes",
      header: t("orphanBytes"),
      size: 120,
      cell: ({ row }) =>
        row.original.summary ? formatBytes(row.original.summary.orphan.bytes) : "-",
    },
    {
      accessorKey: "truncated",
      header: t("coverage"),
      size: 108,
      cell: ({ row }) =>
        row.original.truncated ? (
          <DictBadge variant="warning">{t("truncated")}</DictBadge>
        ) : row.original.summary ? (
          t("full")
        ) : (
          "-"
        ),
    },
    createActionsColumn<Inspection>({
      rowLabel: ({ original }) => `${formatDateTime(original.createdAt)} (${original.id})`,
      header: t("actions"),
      maxInline: 1,
      actions: [{ id: "view", label: t("view"), onSelect: ({ original }) => onView(original.id) }],
    }),
  ];
}

export function Diagnostics({
  controls,
}: {
  controls: ReturnType<typeof inspectionSearch.createControls>;
}) {
  const t = useTranslations("diagnostics");
  const client = useQueryClient();
  const health = $api.useQuery("get", "/api/monitor/diagnostics/health");
  const history = $api.useQuery("get", historyPath, { params: { query: controls.query } });
  const trigger = useApiAction();
  const [selectedId, setSelectedId] = useState<string>();
  const columns = useHistoryColumns(setSelectedId);

  function inspect() {
    void trigger.run((api) => api.POST(historyPath), {
      fallbackError: t("triggerFailed"),
      successMessage: t("queued"),
      invalidateKeys: INVALIDATE_SCOPES.diagnostics,
      onSuccess: () => {
        if (controls.search.page !== 1) controls.updateSearch({ page: 1 });
      },
    });
  }

  return (
    <AdminPage
      title={t("title")}
      actions={
        <>
          <Can permission={PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT}>
            <DiagnosticDownload />
          </Can>
          <RefreshButton
            refreshing={health.isFetching || history.isFetching}
            onRefresh={() => invalidateQueryScope(client, INVALIDATE_SCOPES.diagnostics)}
          />
        </>
      }
    >
      <section className="space-y-3">
        <h2 className="text-base font-semibold">{t("health")}</h2>
        {health.isError && (
          <QueryErrorAlert message={t("healthFailed")} onRetry={() => void health.refetch()} />
        )}
        {health.isPending && <Skeleton className="h-24" />}
        {health.data && <HealthOverview health={health.data} />}
      </section>
      <section className="min-w-0 space-y-4 border-t pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{t("inspection")}</h2>
          <Can permission={PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT}>
            <Button
              type="button"
              size="sm"
              onClick={inspect}
              disabled={trigger.pending || history.isPending}
              aria-busy={trigger.pending}
            >
              <HugeiconsIcon aria-hidden icon={Audit01Icon} size={14} />
              {t("run")}
            </Button>
          </Can>
        </div>
        <LatestCompleted tablePage={controls.search.page} pageSize={controls.search.pageSize} />
        <ServerDataTable
          preferenceKey="monitor-diagnostics-inspections"
          columns={columns}
          defaultColumnPinning={{ start: [], end: ["actions"] }}
          getRowId={(item) => item.id}
          enableSorting={false}
          tableState={controls.tableState}
          filters={<h3 className="text-sm font-semibold">{t("history")}</h3>}
          data={history.data?.items}
          total={history.data?.total}
          loading={history.isPending}
          isError={history.isError}
          errorMessage={t("historyFailed")}
          onRetry={() => void history.refetch()}
        />
      </section>
      {selectedId && <InspectionSheet id={selectedId} onClose={() => setSelectedId(undefined)} />}
    </AdminPage>
  );
}
