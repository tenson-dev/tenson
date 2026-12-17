import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DepartmentUsage } from "../../../components/metering/department-usage";
import {
  metrics,
  type QuotaItem,
  scopes,
  useQuotaLabels,
} from "../../../components/metering/options";
import { QuotaDialog } from "../../../components/metering/quota-dialog";
import { rowActionIcons } from "../../../components/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminFormat } from "../../../lib/format";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter } from "../../../lib/table-search";

const search = defineTableSearch({
  filters: { scopeType: enumFilter(scopes), metricCode: enumFilter(metrics) },
  columnFilters: ["scopeType", "metricCode"],
});
export const Route = createFileRoute("/_dashboard/system/metering")({
  validateSearch: search.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_METERING_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "metering.title") }],
  }),
  component: MeteringPage,
});

function MeteringPage() {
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
  const canEdit = useHasPermission(PERMISSIONS.SYSTEM_METERING_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.SYSTEM_METERING_DELETE);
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
      cell: ({ row }) => periodLabel(row.original.metricCode, row.original.period),
    },
    {
      accessorKey: "limit",
      header: t("limit"),
      cell: ({ row }) => formatNumber(row.original.limit),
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
      title={t("title")}
      description={t("description")}
      actions={
        <Can permission={PERMISSIONS.SYSTEM_METERING_CREATE}>
          <Button size="sm" type="button" onClick={() => setEditing(null)}>
            {t("add")}
          </Button>
        </Can>
      }
    >
      <DepartmentUsage />
      <ServerDataTable
        columns={columns}
        enableSorting={false}
        getRowId={(row) => String(row.id)}
        data={quotas.data?.items}
        total={quotas.data?.total}
        errorMessage={t("loadFailed")}
        isError={quotas.isError}
        onRetry={() => void quotas.refetch()}
        loading={quotas.isPending}
        tableState={tableState}
        filters={
          <>
            <DataTableFacetedFilter
              title={t("scope")}
              columnId="scopeType"
              selectionMode="single"
              showCounts={false}
              options={scopeOptions}
            />
            <DataTableFacetedFilter
              title={t("metric")}
              columnId="metricCode"
              selectionMode="single"
              showCounts={false}
              options={metricOptions}
            />
          </>
        }
      />
      {editing !== undefined && (
        <QuotaDialog editing={editing} onClose={() => setEditing(undefined)} />
      )}
      <ConfirmActionDialog
        controller={confirm}
        title={t("remove")}
        description={(row) =>
          t("removeDetail", {
            name: target(row),
            metric: names[row.metricCode],
            period: periodLabel(row.metricCode, row.period),
          })
        }
        confirmText={common("deleteConfirm")}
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
      />
    </AdminPage>
  );
}
