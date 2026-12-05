import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { buildTree, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DataTable } from "@workspace/ui/components/data-table";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import {
  DATA_SCOPE_LABELS,
  type PermissionCatalogItem,
  RoleFormDialog,
  type RoleItem,
} from "../../../components/system/role-form-dialog";
import { $api, apiFetchClient } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard, useAuthz } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "../../../lib/table-search";

type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const EMPTY_ROLES: RoleItem[] = [];
const EMPTY_PERMISSIONS: PermissionCatalogItem[] = [];
const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const ROLE_INVALIDATE_KEYS = [["get", "/api/roles"], ["authz"]] as const;

export const Route = createFileRoute("/_dashboard/system/roles")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_ROLE_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: RolesPage,
});

function RolesPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();
  const { search, sorting, updateSearch, onPaginationChange, onSortingChange } =
    createUrlTableControls(rawSearch, (next) => {
      void navigate({ search: next });
    });

  const sortByParam =
    search.sortBy === "createdAt" ||
    search.sortBy === "name" ||
    search.sortBy === "code" ||
    search.sortBy === "id"
      ? search.sortBy
      : "id";

  const rolesQuery = $api.useQuery("get", "/api/roles", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.status === "active" || search.status === "disabled"
          ? { status: search.status }
          : {}),
        sortBy: sortByParam,
        sortOrder: search.sortOrder,
      },
    },
  });

  const permissionsQuery = $api.useQuery("get", "/api/permissions");
  const departmentsQuery = $api.useQuery("get", "/api/departments");

  const roles = rolesQuery.data?.items ?? EMPTY_ROLES;
  const permissions = permissionsQuery.data?.items ?? EMPTY_PERMISSIONS;
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;

  const permissionTree = useMemo(() => buildTree(permissions), [permissions]);
  const deptTreeOptions = useMemo(() => buildTree(departments), [departments]);
  const heldPermSet = useMemo(() => new Set(authz?.permissions ?? []), [authz]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<RoleItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteAction = useApiAction();

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const ok = await deleteAction.run(
      () =>
        apiFetchClient.DELETE("/api/roles/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除角色失败",
        successMessage: `已删除角色「${deleteTarget.name}」`,
        invalidateKeys: ROLE_INVALIDATE_KEYS,
      },
    );
    if (ok) {
      setDeleteOpen(false);
    }
  };

  const columns: ColumnDef<RoleItem, unknown>[] = [
    {
      accessorKey: "name",
      header: "角色名称",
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
      header: "角色编码",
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
      cell: ({ row }) => (
        <span
          className={
            row.original.status === "active"
              ? "inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700"
              : "inline-flex rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700"
          }
        >
          {row.original.status === "active" ? "启用" : "停用"}
        </span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: "创建时间",
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "操作",
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => {
        if (row.original.code === SUPER_ADMIN_ROLE_CODE) {
          return <span className="text-xs text-muted-foreground">受保护</span>;
        }
        return (
          <div className="flex items-center gap-1.5">
            <Can permission={PERMISSIONS.SYSTEM_ROLE_UPDATE}>
              <Button
                onClick={() => {
                  setEditingRole(row.original);
                  setDialogOpen(true);
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                编辑权限
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_ROLE_DELETE}>
              <Button
                onClick={() => {
                  setDeleteTarget(row.original);
                  setDeleteOpen(true);
                }}
                size="xs"
                type="button"
                variant="destructive"
              >
                删除
              </Button>
            </Can>
          </div>
        );
      },
    },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">角色管理</h1>
          <p className="text-xs text-muted-foreground">
            动态配置功能权限与五级数据范围（Data Scope），变更后无需重新登录即刻生效。
          </p>
        </div>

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
      </div>

      <DataTable
        columns={columns}
        data={roles}
        getRowId={(row) => String(row.id)}
        loading={rolesQuery.isPending}
        onPaginationChange={onPaginationChange}
        onSortingChange={onSortingChange}
        pagination={{
          page: rolesQuery.data?.page ?? search.page,
          pageSize: rolesQuery.data?.pageSize ?? search.pageSize,
          total: rolesQuery.data?.total ?? 0,
        }}
        sorting={sorting}
        toolbar={
          <form
            className="flex flex-wrap items-center gap-2"
            key={search.keyword ?? ""}
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const value = formData.get("keyword");
              updateSearch({ page: 1, keyword: typeof value === "string" ? value : "" });
            }}
          >
            <input
              className="h-8 w-56 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              defaultValue={search.keyword ?? ""}
              name="keyword"
              placeholder="搜索角色名称或编码..."
              type="search"
            />
            <select
              aria-label="按状态筛选"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
              onChange={(event) =>
                updateSearch({ page: 1, status: event.target.value || undefined })
              }
              value={search.status ?? ""}
            >
              <option value="">全部状态</option>
              <option value="active">启用</option>
              <option value="disabled">停用</option>
            </select>
            <Button size="xs" type="submit" variant="outline">
              搜索
            </Button>
          </form>
        }
      />

      <RoleFormDialog
        deptTreeOptions={deptTreeOptions}
        editingRole={editingRole}
        heldPermSet={heldPermSet}
        isSuperAdmin={Boolean(authz?.isSuperAdmin)}
        key={dialogOpen ? `role-${editingRole?.id ?? "create"}` : "role-closed"}
        onOpenChange={setDialogOpen}
        open={dialogOpen}
        permissionTree={permissionTree}
      />

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除角色「${deleteTarget.name}」吗？若该角色仍绑定了用户，操作将被拒绝。`
            : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        title="删除角色"
        variant="destructive"
      />
    </div>
  );
}
