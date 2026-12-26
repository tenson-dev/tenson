import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableEmpty,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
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

function AgentMeteringPage() {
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
