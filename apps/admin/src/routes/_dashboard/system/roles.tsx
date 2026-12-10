import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { buildTree, DICT_CODES, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { Button } from "@workspace/ui/components/button";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { useDepartmentTree } from "../../../components/department-filter-sidebar";
import { DictTag } from "../../../components/dict-tag";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import {
  DATA_SCOPE_LABELS,
  type PermissionCatalogItem,
  RoleFormDialog,
  type RoleItem,
} from "../../../components/system/role-form-dialog";
import { $api } from "../../../lib/api";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table-search";

const EMPTY_PERMISSIONS: PermissionCatalogItem[] = [];

const roleStatusFilter = enumFilter(["active", "disabled"] as const);

const rolesTableSearch = defineTableSearch({
  sortBy: ["createdAt", "name", "code", "id"] as const,
  defaultSortBy: "id",
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    status: roleStatusFilter,
  },
});

export const Route = createFileRoute("/_dashboard/system/roles")({
  validateSearch: rolesTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_ROLE_LIST),
  component: RolesPage,
});

function RolesPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();
  const canUpdateRole = useHasPermission(PERMISSIONS.SYSTEM_ROLE_UPDATE);
  const canDeleteRole = useHasPermission(PERMISSIONS.SYSTEM_ROLE_DELETE);
  const { query, tableState } = rolesTableSearch.createControls(rawSearch, (update) => {
    void navigate({ search: update });
  });

  const rolesQuery = $api.useQuery("get", "/api/roles", {
    params: { query },
  });

  const permissionsQuery = $api.useQuery("get", "/api/permissions");
  const { tree: deptTreeOptions } = useDepartmentTree();

  const permissions = permissionsQuery.data?.items ?? EMPTY_PERMISSIONS;
  const permissionTree = useMemo(() => buildTree(permissions), [permissions]);
  const heldPermSet = useMemo(() => new Set(authz?.permissions ?? []), [authz]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const deleteConfirm = useConfirmAction<RoleItem>();

  const columns: DataTableColumnDefList<RoleItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title="角色名称" />,
      meta: { label: "角色名称" },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <span className="font-medium">{row.original.name}</span>
          {row.original.code === SUPER_ADMIN_ROLE_CODE ? (
            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
              内置超管
            </span>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "code",
      header: ({ column }) => <DataTableColumnHeader column={column} title="角色编码" />,
      meta: { label: "角色编码" },
      cell: ({ row }) => <code className="text-xs text-muted-foreground">{row.original.code}</code>,
    },
    {
      accessorKey: "dataScope",
      header: "数据范围",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="inline-flex rounded-md border bg-muted/40 px-2 py-0.5 text-xs">
          {DATA_SCOPE_LABELS[row.original.dataScope]}
          {row.original.dataScope === "CUSTOM" ? ` (${row.original.customDeptIds.length})` : ""}
        </span>
      ),
    },
    {
      id: "permissionCount",
      header: "权限数",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {row.original.code === SUPER_ADMIN_ROLE_CODE
            ? "全部权限"
            : `${row.original.permissionCodes.length} 项`}
        </span>
      ),
    },
    {
      accessorKey: "userCount",
      header: "关联用户",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.userCount}</span>
      ),
    },
    {
      accessorKey: "status",
      header: "状态",
      enableSorting: false,
      cell: ({ row }) => <DictTag code={DICT_CODES.COMMON_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="创建时间" />,
      meta: { label: "创建时间" },
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    createActionsColumn<RoleItem>({
      header: "操作",
      size: 160,
      maxInline: 1,
      emptyContent: (row) =>
        row.original.code === SUPER_ADMIN_ROLE_CODE ? (
          <span className="text-xs text-muted-foreground">受保护</span>
        ) : null,
      actions: (row) => {
        if (row.original.code === SUPER_ADMIN_ROLE_CODE) {
          return [];
        }
        return [
          {
            id: "edit",
            label: "编辑权限",
            hidden: !canUpdateRole,
            onSelect: (targetRow) => {
              setEditingRole(targetRow.original);
              setDialogOpen(true);
            },
          },
          { type: "separator" },
          {
            id: "delete",
            label: "删除",
            hidden: !canDeleteRole,
            destructive: true,
            onSelect: (targetRow) => deleteConfirm.request(targetRow.original),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <Can permission={PERMISSIONS.SYSTEM_ROLE_CREATE}>
          <Button
            onClick={() => {
              setEditingRole(null);
              setDialogOpen(true);
            }}
            size="sm"
          >
            新增角色
          </Button>
        </Can>
      }
      description="动态配置功能权限与五级数据范围（Data Scope），变更后无需重新登录即刻生效。"
      title="角色管理"
    >
      <ServerDataTable
        columns={columns}
        data={rolesQuery.data?.items}
        errorMessage="加载角色列表失败，请稍后重试。"
        filters={
          <DataTableDictionaryFilter
            code={DICT_CODES.COMMON_STATUS}
            columnId="status"
            title="状态"
          />
        }
        getRowId={(row) => String(row.id)}
        isError={rolesQuery.isError}
        loading={rolesQuery.isPending}
        onRetry={() => void rolesQuery.refetch()}
        searchAriaLabel="搜索角色名称或编码"
        searchPlaceholder="搜索角色名称或编码…"
        tableState={tableState}
        total={rolesQuery.data?.total}
      />

      <RoleFormDialog
        deptTreeOptions={deptTreeOptions}
        editingRole={editingRole}
        heldPermSet={heldPermSet}
        isSuperAdmin={Boolean(authz?.isSuperAdmin)}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        permissionTree={permissionTree}
      />

      <ConfirmActionDialog
        confirmText="确认删除"
        controller={deleteConfirm}
        description={(target) =>
          `确认删除角色「${target.name}」吗？若该角色仍绑定了用户，操作将被拒绝。`
        }
        onConfirm={(target, run) =>
          run(
            (api) =>
              api.DELETE("/api/roles/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: "删除角色失败",
              successMessage: `已删除角色「${target.name}」`,
              invalidateKeys: INVALIDATE_SCOPES.roles,
            },
          )
        }
        title="删除角色"
      />
    </AdminPage>
  );
}
