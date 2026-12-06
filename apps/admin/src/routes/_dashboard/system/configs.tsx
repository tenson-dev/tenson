import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useEffect, useRef, useState } from "react";

import { Can } from "../../../components/can";
import {
  CONFIG_INVALIDATE_KEYS,
  ConfigFormDialog,
  type SystemConfigItem,
} from "../../../components/system/config-form-dialog";
import { $api, apiFetchClient } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "../../../lib/table-search";

const EMPTY_CONFIGS: SystemConfigItem[] = [];

export const Route = createFileRoute("/_dashboard/system/configs")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_CONFIG_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: SystemConfigsPage,
});

function SystemConfigsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, tableState } = createUrlTableControls(rawSearch, (update) => {
    void navigate({ search: update });
  });

  const sortByParam =
    search.sortBy === "updatedAt" ||
    search.sortBy === "name" ||
    search.sortBy === "configKey" ||
    search.sortBy === "id"
      ? search.sortBy
      : undefined;

  const configsQuery = $api.useQuery("get", "/api/configs", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.isBuiltin ? { isBuiltin: search.isBuiltin } : {}),
        ...(sortByParam ? { sortBy: sortByParam, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const configs = configsQuery.data?.items ?? EMPTY_CONFIGS;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingConfig, setEditingConfig] = useState<SystemConfigItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SystemConfigItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const deleteAction = useApiAction();
  const refreshAction = useApiAction();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const ok = await deleteAction.run(
      () =>
        apiFetchClient.DELETE("/api/configs/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除系统参数失败",
        successMessage: `已删除系统参数「${deleteTarget.name}」`,
        invalidateKeys: CONFIG_INVALIDATE_KEYS,
      },
    );
    if (ok && mountedRef.current) {
      setDeleteOpen(false);
    }
  };

  const handleRefreshCache = async () => {
    await refreshAction.run(() => apiFetchClient.POST("/api/configs/refresh-cache"), {
      fallbackError: "刷新系统参数缓存失败",
      successMessage: (data) => `已清理 ${data?.clearedKeys ?? 0} 条 Redis 系统参数缓存`,
      invalidateKeys: CONFIG_INVALIDATE_KEYS,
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
    {
      id: "actions",
      header: "操作",
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex items-center gap-1.5">
          <Can permission={PERMISSIONS.SYSTEM_CONFIG_UPDATE}>
            <Button
              onClick={() => {
                setEditingConfig(row.original);
                setDialogOpen(true);
              }}
              size="xs"
              type="button"
              variant="ghost"
            >
              编辑
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_CONFIG_DELETE}>
            <Button
              disabled={row.original.isBuiltin}
              onClick={() => {
                setDeleteTarget(row.original);
                setDeleteOpen(true);
              }}
              size="xs"
              title={row.original.isBuiltin ? "内置系统参数不可删除" : undefined}
              type="button"
              variant="destructive"
            >
              删除
            </Button>
          </Can>
        </div>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">系统参数</h1>
          <p className="text-xs text-muted-foreground">
            管理全局运行期配置项（Redis 按键缓存，变更即刻失效）；内置系统参数受保护禁止删除。
          </p>
        </div>

        <div className="flex items-center gap-2">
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
        </div>
      </div>

      <DataTable
        columns={columns}
        data={configs}
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={configsQuery.isPending}
        manualFiltering
        manualPagination
        manualSorting
        rowCount={configsQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch
              aria-label="搜索参数名称或参数键"
              placeholder="搜索参数名称或参数键…"
            />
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
          </div>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>

      <ConfigFormDialog
        editing={editingConfig}
        key={dialogOpen ? `cfg-${editingConfig?.id ?? "create"}` : "cfg-closed"}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
      />

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除系统参数「${deleteTarget.name}」(${deleteTarget.configKey}) 吗？删除后对应 Redis 缓存将立即清空。`
            : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        title="删除系统参数"
        variant="destructive"
      />
    </div>
  );
}
