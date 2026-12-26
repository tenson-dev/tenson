import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import {
  ConfigFormDialog,
  type SystemConfigItem,
} from "../../../components/system/config-form-dialog";
import { ConfigKeyCell, ConfigValueCell } from "../../../components/system/config-table-cells";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import {
  booleanStringFilter,
  defineTableSearch,
  stringFilter,
} from "../../../lib/table/table-search";

const configsTableSearch = defineTableSearch({
  sortBy: ["updatedAt", "name", "configKey", "id"] as const,
  columnFilters: ["isBuiltin"],
  filters: {
    keyword: stringFilter,
    isBuiltin: booleanStringFilter,
  },
});

export const Route = createFileRoute("/_dashboard/system/configs")({
  validateSearch: configsTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_CONFIG_LIST),
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "system.configs.title") }],
  }),
  component: SystemConfigsPage,
});

function SystemConfigsPage() {
  const tSystem = useTranslations("system");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateConfig = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_UPDATE);
  const canDeleteConfig = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_DELETE);
  const { session } = Route.useRouteContext();
  const agentReader = useHasPermission(PERMISSIONS.AGENT_SETTING_READ);
  const canReadAgentSettings = agentReader && session.impersonatedBy === null;
  const canReadSettings = useHasPermission(PERMISSIONS.SYSTEM_SETTING_READ);
  const { query, tableState } = configsTableSearch.createControls(rawSearch, (update, replace) => {
    void navigate({ search: update, replace });
  });

  const configsQuery = $api.useQuery("get", "/api/configs", {
    params: { query },
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingConfig, setEditingConfig] = useState<SystemConfigItem | null>(null);
  const deleteConfirm = useConfirmAction<SystemConfigItem>();
  const refreshAction = useApiAction();

  const handleRefreshCache = async () => {
    await refreshAction.run((api) => api.POST("/api/configs/refresh-cache"), {
      fallbackError: tSystem("configs.refreshFailed"),
      successMessage: (data) => tSystem("configs.refreshed", { count: data?.clearedKeys ?? 0 }),
      invalidateKeys: INVALIDATE_SCOPES.configs,
    });
  };

  const columns: DataTableColumnDefList<SystemConfigItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("configs.name")} />
      ),
      meta: { label: tSystem("configs.name") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          {row.original.remark ? (
            <div
              className="max-w-xs truncate text-[11px] text-muted-foreground"
              title={row.original.remark}
            >
              {row.original.remark}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "configKey",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("configs.key")} />
      ),
      meta: { label: tSystem("configs.key") },
      cell: ({ row }) => (
        <ConfigKeyCell
          config={row.original}
          canReadSettings={canReadSettings}
          canReadAgentSettings={canReadAgentSettings}
        />
      ),
    },
    {
      accessorKey: "configValue",
      header: tSystem("configs.value"),
      enableSorting: false,
      cell: ({ row }) => <ConfigValueCell config={row.original} />,
    },
    {
      accessorKey: "isBuiltin",
      header: tSystem("common.type"),
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.isBuiltin ? "info" : "secondary"}>
          {row.original.isBuiltin ? tSystem("common.builtIn") : tSystem("common.custom")}
        </DictBadge>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={tSystem("common.mostRecentUpdate")} />
      ),
      meta: { label: tSystem("common.mostRecentUpdate") },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.updatedAt)}</div>
          {row.original.updatedByName ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span>{tSystem("configs.updatedBy", { name: row.original.updatedByName })}</span>
              {row.original.updatedByArchived ? (
                <DictBadge variant="secondary">{tSystem("common.archivedUser")}</DictBadge>
              ) : null}
            </div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<SystemConfigItem>({
      header: tSystem("common.actions"),
      maxInline: 1,
      actions: [
        {
          id: "edit",
          label: tSystem("common.edit"),
          hidden: !canUpdateConfig,
          onSelect: (targetRow) => {
            setEditingConfig(targetRow.original);
            setDialogOpen(true);
          },
        },
        { type: "separator" },
        {
          id: "delete",
          label: tSystem("common.delete"),
          menuIcon: rowActionIcons.delete,
          hidden: !canDeleteConfig,
          disabled: ({ original }) => original.isBuiltin || original.managedGroup !== null,
          destructive: true,
          onSelect: (targetRow) => deleteConfirm.request(targetRow.original),
        },
      ],
    }),
  ];

  return (
    <AdminPage
      actions={
        <>
          <Can permission={PERMISSIONS.SYSTEM_CONFIG_UPDATE}>
            <Button
              disabled={refreshAction.pending}
              onClick={() => void handleRefreshCache()}
              size="sm"
              type="button"
              variant="outline"
            >
              {refreshAction.pending
                ? tSystem("common.refreshing")
                : tSystem("common.refreshCache")}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_CONFIG_CREATE}>
            <Button
              onClick={() => {
                setEditingConfig(null);
                setDialogOpen(true);
              }}
              size="sm"
              type="button"
            >
              {tSystem("configs.create")}
            </Button>
          </Can>
        </>
      }
      description={tSystem("configs.description")}
      title={tSystem("configs.title")}
    >
      <ServerDataTable
        columns={columns}
        data={configsQuery.data?.items}
        errorMessage={tSystem("configs.loadFailed")}
        filters={
          <DataTableFacetedFilter
            columnId="isBuiltin"
            options={[
              { label: tSystem("configs.filterBuiltin"), value: "true" },
              { label: tSystem("configs.filterCustom"), value: "false" },
            ]}
            selectionMode="single"
            showCounts={false}
            title={tSystem("configs.filterType")}
          />
        }
        getRowId={(row) => String(row.id)}
        isError={configsQuery.isError}
        loading={configsQuery.isPending}
        onRetry={() => void configsQuery.refetch()}
        searchAriaLabel={tSystem("configs.search")}
        searchPlaceholder={tSystem("configs.searchPlaceholder")}
        tableState={tableState}
        total={configsQuery.data?.total}
      />

      <ConfigFormDialog editing={editingConfig} onOpenChange={setDialogOpen} open={dialogOpen} />

      <ConfirmActionDialog
        confirmText={tSystem("common.deleteConfirm")}
        controller={deleteConfirm}
        description={(target) =>
          tSystem("configs.deleteDescription", { name: target.name, key: target.configKey })
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/configs/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: tSystem("configs.deleteFailed"),
              successMessage: tSystem("configs.deleted", { name: target.name }),
              invalidateKeys: INVALIDATE_SCOPES.configs,
            },
          )
        }
        title={tSystem("configs.delete")}
      />
    </AdminPage>
  );
}
