import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { useState } from "react";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import {
  ConfigFormDialog,
  type SystemConfigItem,
} from "../../../components/system/config-form-dialog";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { booleanStringFilter, defineTableSearch, stringFilter } from "../../../lib/table-search";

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
  component: SystemConfigsPage,
});

function SystemConfigsPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateConfig = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_UPDATE);
  const canDeleteConfig = useHasPermission(PERMISSIONS.SYSTEM_CONFIG_DELETE);
  const { query, tableState } = configsTableSearch.createControls(rawSearch, (update) => {
    void navigate({ search: update });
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
      fallbackError: "刷新系统参数缓存失败",
      successMessage: (data) => `已清理 ${data?.clearedKeys ?? 0} 条系统参数缓存`,
      invalidateKeys: INVALIDATE_SCOPES.configs,
    });
  };

  const columns: DataTableColumnDefList<SystemConfigItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title="参数名称" />,
      meta: { label: "参数名称" },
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
      header: ({ column }) => <DataTableColumnHeader column={column} title="参数键" />,
      meta: { label: "参数键" },
      cell: ({ row }) => (
        <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
          {row.original.configKey}
        </code>
      ),
    },
    {
      accessorKey: "configValue",
      header: "参数值",
      enableSorting: false,
      cell: ({ row }) => (
        <code
          className="block max-w-xs truncate text-xs text-muted-foreground"
          title={row.original.configValue}
        >
          {row.original.configValue || "(空)"}
        </code>
      ),
    },
    {
      accessorKey: "isBuiltin",
      header: "类型",
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.isBuiltin ? "info" : "secondary"}>
          {row.original.isBuiltin ? "内置" : "自定义"}
        </DictBadge>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="最近更新" />,
      meta: { label: "最近更新" },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.updatedAt)}</div>
          {row.original.updatedByName ? (
            <div className="text-[11px]">更新人：{row.original.updatedByName}</div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<SystemConfigItem>({
      header: "操作",
      maxInline: 1,
      actions: [
        {
          id: "edit",
          label: "编辑",
          hidden: !canUpdateConfig,
          onSelect: (targetRow) => {
            setEditingConfig(targetRow.original);
            setDialogOpen(true);
          },
        },
        { type: "separator" },
        {
          id: "delete",
          label: "删除",
          hidden: !canDeleteConfig,
          disabled: (targetRow) => targetRow.original.isBuiltin,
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
              {refreshAction.pending ? "刷新中..." : "刷新缓存"}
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
              新增参数
            </Button>
          </Can>
        </>
      }
      description="管理全局运行期配置项，变更即时生效；内置系统参数受保护禁止删除。"
      title="系统参数"
    >
      <ServerDataTable
        columns={columns}
        data={configsQuery.data?.items}
        errorMessage="加载系统参数列表失败，请稍后重试。"
        filters={
          <DataTableFacetedFilter
            columnId="isBuiltin"
            options={[
              { label: "内置参数", value: "true" },
              { label: "自定义参数", value: "false" },
            ]}
            selectionMode="single"
            showCounts={false}
            title="参数类型"
          />
        }
        getRowId={(row) => String(row.id)}
        isError={configsQuery.isError}
        loading={configsQuery.isPending}
        onRetry={() => void configsQuery.refetch()}
        searchAriaLabel="搜索参数名称或参数键"
        searchPlaceholder="搜索参数名称或参数键…"
        tableState={tableState}
        total={configsQuery.data?.total}
      />

      <ConfigFormDialog editing={editingConfig} onOpenChange={setDialogOpen} open={dialogOpen} />

      <ConfirmActionDialog
        confirmText="确认删除"
        controller={deleteConfirm}
        description={(target) =>
          `确认删除系统参数「${target.name}」(${target.configKey}) 吗？删除后对应缓存将立即清空。`
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/configs/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: "删除系统参数失败",
              successMessage: `已删除系统参数「${target.name}」`,
              invalidateKeys: INVALIDATE_SCOPES.configs,
            },
          )
        }
        title="删除系统参数"
      />
    </AdminPage>
  );
}
