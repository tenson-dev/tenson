import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import { METERING_ENFORCEMENT_MODES, type MeteringEnforcementMode } from "@tenson/shared/settings";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableEmpty,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { FieldTitle } from "@tenson/ui/components/field";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@tenson/ui/components/segmented-control";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useId, useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { DepartmentUsage } from "../../../components/metering/department-usage";
import {
  metrics,
  type QuotaItem,
  scopes,
  useQuotaLabels,
} from "../../../components/metering/options";
import { QuotaDialog } from "../../../components/metering/quota-dialog";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminFormat } from "../../../lib/i18n/format";
import { defineTableSearch, enumFilter } from "../../../lib/table/table-search";

const search = defineTableSearch({
  filters: { scopeType: enumFilter(scopes), metricCode: enumFilter(metrics) },
  columnFilters: ["scopeType", "metricCode"],
});

export const Route = createFileRoute("/_dashboard/agent/metering")({
  validateSearch: search.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.AGENT_METERING_LIST),
  staticData: { breadcrumb: "metering.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "metering.title") }],
  }),
  component: AgentMeteringPage,
});

function EnforcementModeBar({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("metering");
  const tMode = useTranslations("settings.fields.agentMeteringEnforcementMode");
  const modeLabelId = useId();
  const modeQuery = $api.useQuery("get", "/api/metering/enforcement-mode");
  const action = useApiAction();

  const handleModeChange = (next: MeteringEnforcementMode | null) => {
    if (!next || !canEdit || next === modeQuery.data?.mode) return;
    void action.run(
      (api) => api.PATCH("/api/metering/enforcement-mode", { body: { mode: next } }),
      {
        fallbackError: t("enforcementSaveFailed"),
        successMessage: t("enforcementSaved"),
        invalidateKeys: INVALIDATE_SCOPES.metering,
      },
    );
  };

  return (
    <section
      aria-labelledby={modeLabelId}
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-5 py-3.5 shadow-xs"
    >
      <div className="min-w-0 space-y-0.5">
        <FieldTitle id={modeLabelId} className="text-sm font-medium text-foreground">
          {tMode("label")}
        </FieldTitle>
        <p className="text-xs text-muted-foreground">{tMode("description")}</p>
      </div>
      {modeQuery.isPending ? (
        <Skeleton className="h-8 w-56 rounded-lg" />
      ) : (
        <SegmentedControl<MeteringEnforcementMode>
          aria-labelledby={modeLabelId}
          disabled={!canEdit || action.pending || modeQuery.isError}
          onValueChange={handleModeChange}
          size="sm"
          value={modeQuery.data?.mode ?? "enforce"}
        >
          <SegmentedControlIndicator />
          {METERING_ENFORCEMENT_MODES.map((mode) => (
            <SegmentedControlItem key={mode} value={mode}>
              {tMode(`options.${mode}`)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      )}
    </section>
  );
}

function AgentMeteringPage() {
  const { session } = Route.useRouteContext();
  const impersonated = session.impersonatedBy !== null;
  const t = useTranslations("metering");
  const common = useTranslations("system.common");
  const { formatNumber } = useAdminFormat();
  const { target, names, scopeOptions, metricOptions, periodLabel } = useQuotaLabels();
  const navigate = useNavigate({ from: Route.fullPath });
  const { query, tableState } = search.createControls(
    Route.useSearch(),
    (update, replace) => void navigate({ search: update, replace }),
  );
  const quotas = $api.useQuery("get", "/api/metering/quotas", { params: { query } });
  const [editing, setEditing] = useState<QuotaItem | null>();
  const confirm = useConfirmAction<QuotaItem>();
  const canCreate = useHasPermission(PERMISSIONS.AGENT_METERING_CREATE);
  const canEdit = useHasPermission(PERMISSIONS.AGENT_METERING_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.AGENT_METERING_DELETE);
  const hasFilters = Boolean(query.scopeType || query.metricCode);

  const columns: DataTableColumnDefList<QuotaItem> = [
    { accessorKey: "scopeType", header: t("scope"), cell: ({ row }) => t(row.original.scopeType) },
    {
      accessorKey: "scopeId",
      header: t("target"),
      cell: ({ row }) => (row.original.scopeType === "global" ? "—" : target(row.original)),
    },
    {
      accessorKey: "metricCode",
      header: t("metric"),
      cell: ({ row }) => names[row.original.metricCode],
    },
    {
      accessorKey: "period",
      header: t("period"),
      cell: ({ row }) => periodLabel(row.original.period),
    },
    {
      accessorKey: "limit",
      header: t("limit"),
      cell: ({ row }) => (
        <span className="font-mono text-xs tabular-nums">{formatNumber(row.original.limit)}</span>
      ),
    },
    createActionsColumn<QuotaItem>({
      rowLabel: ({ original }) =>
        `${target(original)} · ${names[original.metricCode]} (#${original.id})`,
      header: common("actions"),
      maxInline: 1,
      actions: [
        {
          id: "edit",
          label: common("edit"),
          hidden: !canEdit,
          onSelect: (row) => setEditing(row.original),
        },
        {
          id: "delete",
          label: common("delete"),
          hidden: !canDelete,
          destructive: true,
          menuIcon: rowActionIcons.delete,
          onSelect: (row) => confirm.request(row.original),
        },
      ],
    }),
  ];

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.AGENT_METERING_CREATE}>
          <Button onClick={() => setEditing(null)} size="sm" type="button">
            {t("add")}
          </Button>
        </Can>
      }
      description={t("description")}
      title={t("title")}
    >
      <EnforcementModeBar canEdit={canEdit && !impersonated} />
      <DepartmentUsage />
      <ServerDataTable
        columns={columns}
        data={quotas.data?.items}
        enableSorting={false}
        empty={
          hasFilters ? undefined : (
            <DataTableEmpty
              action={
                canCreate ? (
                  <Button
                    onClick={() => setEditing(null)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t("add")}
                  </Button>
                ) : undefined
              }
              description={t("emptyDescription")}
              title={t("emptyTitle")}
            />
          )
        }
        errorMessage={t("loadFailed")}
        filters={
          <>
            <DataTableFacetedFilter
              columnId="scopeType"
              options={scopeOptions}
              selectionMode="single"
              showCounts={false}
              title={t("scope")}
            />
            <DataTableFacetedFilter
              columnId="metricCode"
              options={metricOptions}
              selectionMode="single"
              showCounts={false}
              title={t("metric")}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={quotas.isError}
        loading={quotas.isPending}
        onRetry={() => void quotas.refetch()}
        preferenceKey="agent-metering"
        tableState={tableState}
        total={quotas.data?.total}
      />
      {editing !== undefined && (
        <QuotaDialog editing={editing} onClose={() => setEditing(undefined)} />
      )}
      <ConfirmActionDialog
        confirmText={common("deleteConfirm")}
        controller={confirm}
        description={(row) =>
          t("removeDetail", {
            name: target(row),
            metric: names[row.metricCode],
            period: periodLabel(row.period),
          })
        }
        onConfirm={(row, run) =>
          run(
            (api) => api.DELETE("/api/metering/quotas/{id}", { params: { path: { id: row.id } } }),
            {
              fallbackError: t("deleteFailed"),
              successMessage: t("deleted"),
              invalidateKeys: INVALIDATE_SCOPES.metering,
            },
          )
        }
        title={t("remove")}
      />
    </AdminPage>
  );
}
