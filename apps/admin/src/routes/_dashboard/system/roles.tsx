import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { DATA_SCOPES, type DataScope, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DataTable } from "@workspace/ui/components/data-table";
import { buildDeptTree, DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { type FormEvent, useMemo, useState } from "react";
import { toast } from "sonner";

import { Can } from "../../../components/can";
import { $api, apiFetchClient } from "../../../lib/api";
import { evaluatePermissionGuard, useAuthz } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
  type TableSearchParams,
} from "../../../lib/table-search";

type RoleItem = ApiComponents["schemas"]["RoleItem"];
type PermissionCatalogItem = ApiComponents["schemas"]["PermissionCatalogItem"];
type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const EMPTY_ROLES: RoleItem[] = [];
const EMPTY_PERMISSIONS: PermissionCatalogItem[] = [];
const EMPTY_DEPARTMENTS: DepartmentItem[] = [];

const DATA_SCOPE_LABELS: Record<DataScope, string> = {
  ALL: "全部数据",
  CUSTOM: "自定义部门",
  DEPT: "仅本部门",
  DEPT_AND_CHILD: "本部门及以下",
  SELF: "仅本人",
};

interface PermissionNode extends PermissionCatalogItem {
  children: PermissionNode[];
}

function buildPermissionTree(flat: readonly PermissionCatalogItem[]): PermissionNode[] {
  const byId = new Map<number, PermissionNode>();
  const roots: PermissionNode[] = [];
  for (const item of flat) {
    byId.set(item.id, { ...item, children: [] });
  }
  for (const item of flat) {
    const node = byId.get(item.id)!;
    if (item.parentId !== null && byId.has(item.parentId)) {
      byId.get(item.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function collectSubtreeCodes(node: PermissionNode): string[] {
  const codes = [node.code];
  for (const child of node.children) {
    codes.push(...collectSubtreeCodes(child));
  }
  return codes;
}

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
  const search = parseTableSearchParams(rawSearch);
  const navigate = useNavigate({ from: Route.fullPath });
  const queryClient = useQueryClient();
  const authz = useAuthz();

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

  const permissionTree = useMemo(() => buildPermissionTree(permissions), [permissions]);
  const deptTreeOptions = useMemo(() => buildDeptTree(departments), [departments]);
  const heldPermSet = useMemo(() => new Set(authz?.permissions ?? []), [authz]);

  // Modal state (shared for create & edit)
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleItem | null>(null);
  const [formCode, setFormCode] = useState("");
  const [formName, setFormName] = useState("");
  const [formStatus, setFormStatus] = useState<"active" | "disabled">("active");
  const [formDataScope, setFormDataScope] = useState<DataScope>(DATA_SCOPES.SELF);
  const [formPermCodes, setFormPermCodes] = useState<string[]>([]);
  const [formCustomDeptIds, setFormCustomDeptIds] = useState<number[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Delete confirm dialog state
  const [deleteTarget, setDeleteTarget] = useState<RoleItem | null>(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const updateSearch = (patch: Partial<TableSearchParams>) => {
    void navigate({
      search: serializeTableSearchParams({
        ...search,
        ...patch,
      }),
    });
  };

  const invalidateRoles = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["get", "/api/roles"] }),
      queryClient.invalidateQueries({ queryKey: ["authz"] }),
    ]);
  };

  const openCreateModal = () => {
    setEditingRole(null);
    setFormCode("");
    setFormName("");
    setFormStatus("active");
    setFormDataScope(DATA_SCOPES.SELF);
    setFormPermCodes([]);
    setFormCustomDeptIds([]);
    setDialogOpen(true);
  };

  const openEditModal = (role: RoleItem) => {
    setEditingRole(role);
    setFormCode(role.code);
    setFormName(role.name);
    setFormStatus(role.status);
    setFormDataScope(role.dataScope);
    setFormPermCodes([...role.permissionCodes]);
    setFormCustomDeptIds([...role.customDeptIds]);
    setDialogOpen(true);
  };

  const togglePermissionNode = (node: PermissionNode, checked: boolean) => {
    const affected = collectSubtreeCodes(node).filter(
      (code) => authz?.isSuperAdmin || heldPermSet.has(code),
    );
    setFormPermCodes((prev) => {
      const next = new Set(prev);
      for (const code of affected) {
        if (checked) next.add(code);
        else next.delete(code);
      }
      return Array.from(next);
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const payloadDeptIds = formDataScope === DATA_SCOPES.CUSTOM ? formCustomDeptIds : [];
      if (editingRole) {
        const { response, error } = await apiFetchClient.PATCH("/api/roles/{id}", {
          params: { path: { id: editingRole.id } },
          body: {
            name: formName.trim(),
            dataScope: formDataScope,
            status: formStatus,
            permissionCodes: formPermCodes,
            customDeptIds: payloadDeptIds,
          },
        });
        if (!response.ok) {
          toast.error(error?.message || "更新角色失败");
          return;
        }
        toast.success("角色已更新，关联用户的权限快照已即时刷新");
      } else {
        const { response, error } = await apiFetchClient.POST("/api/roles", {
          body: {
            code: formCode.trim(),
            name: formName.trim(),
            dataScope: formDataScope,
            status: formStatus,
            permissionCodes: formPermCodes,
            customDeptIds: payloadDeptIds,
          },
        });
        if (!response.ok) {
          toast.error(error?.message || "新增角色失败");
          return;
        }
        toast.success("角色创建成功");
      }
      setDialogOpen(false);
      await invalidateRoles();
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.DELETE("/api/roles/{id}", {
        params: { path: { id: deleteTarget.id } },
      });
      if (!response.ok) {
        toast.error(error?.message || "删除角色失败");
        return;
      }
      toast.success(`已删除角色「${deleteTarget.name}」`);
      setDeleteTarget(null);
      await invalidateRoles();
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const sorting: SortingState = search.sortBy
    ? [{ id: search.sortBy, desc: search.sortOrder === "desc" }]
    : [];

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
          {row.original.dataScope === DATA_SCOPES.CUSTOM
            ? `（${row.original.customDeptIds.length} 部门）`
            : ""}
        </span>
      ),
    },
    {
      id: "permissionCount",
      header: "权限数",
      enableSorting: false,
      cell: ({ row }) =>
        row.original.code === SUPER_ADMIN_ROLE_CODE ? (
          <span className="text-xs text-muted-foreground">全部</span>
        ) : (
          <span className="text-xs">{row.original.permissionCodes.length} 项</span>
        ),
    },
    {
      accessorKey: "userCount",
      header: "关联用户",
      enableSorting: false,
      cell: ({ row }) => <span className="text-xs">{row.original.userCount} 人</span>,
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
              : "inline-flex rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700"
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
        const isBuiltIn = row.original.code === SUPER_ADMIN_ROLE_CODE;
        if (isBuiltIn) {
          return <span className="text-xs text-muted-foreground">受保护</span>;
        }
        return (
          <div className="flex items-center gap-1.5">
            <Can permission={PERMISSIONS.SYSTEM_ROLE_UPDATE}>
              <Button
                onClick={() => openEditModal(row.original)}
                size="xs"
                type="button"
                variant="ghost"
              >
                编辑权限
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_ROLE_DELETE}>
              <Button
                onClick={() => setDeleteTarget(row.original)}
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

  const renderPermissionNodes = (nodes: readonly PermissionNode[], depth: number) =>
    nodes.map((node) => {
      const checked = formPermCodes.includes(node.code);
      const disabled = !authz?.isSuperAdmin && !heldPermSet.has(node.code);
      return (
        <div key={node.id}>
          <label
            className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-muted"
            style={{ paddingLeft: `${depth * 18 + 8}px` }}
          >
            <input
              checked={checked}
              className="size-3.5 accent-primary"
              disabled={disabled}
              onChange={(event) => togglePermissionNode(node, event.target.checked)}
              type="checkbox"
            />
            <span className="font-medium">{node.name}</span>
            <code className="text-[10px] text-muted-foreground">{node.code}</code>
          </label>
          {node.children.length > 0 ? renderPermissionNodes(node.children, depth + 1) : null}
        </div>
      );
    });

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
          <Button onClick={openCreateModal} size="sm">
            新增角色
          </Button>
        </Can>
      </div>

      <DataTable
        columns={columns}
        data={roles}
        getRowId={(row) => String(row.id)}
        loading={rolesQuery.isPending}
        onPaginationChange={({ page, pageSize }) => updateSearch({ page, pageSize })}
        onSortingChange={(updater) => {
          const next = typeof updater === "function" ? updater(sorting) : updater;
          const first = next[0];
          updateSearch({
            page: 1,
            sortBy: first?.id,
            sortOrder: first ? (first.desc ? "desc" : "asc") : "desc",
          });
        }}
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

      <Dialog onOpenChange={setDialogOpen} open={dialogOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingRole ? `编辑角色：${editingRole.name}` : "新增角色"}</DialogTitle>
            <DialogDescription>非超级管理员仅可授予自身持有的权限码与数据范围。</DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleSubmit(event);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="role-code">
                  角色编码
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm disabled:opacity-60"
                  disabled={Boolean(editingRole)}
                  id="role-code"
                  onChange={(event) => setFormCode(event.target.value)}
                  placeholder="例如：dept_manager"
                  required
                  value={formCode}
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="role-name">
                  角色名称
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="role-name"
                  onChange={(event) => setFormName(event.target.value)}
                  placeholder="例如：部门经理"
                  required
                  value={formName}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="role-datascope">
                  数据范围 (Data Scope)
                </label>
                <select
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="role-datascope"
                  onChange={(event) => setFormDataScope(event.target.value as DataScope)}
                  value={formDataScope}
                >
                  {Object.entries(DATA_SCOPE_LABELS).map(([scopeKey, label]) => (
                    <option key={scopeKey} value={scopeKey}>
                      {label} ({scopeKey})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="role-status">
                  状态
                </label>
                <select
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="role-status"
                  onChange={(event) => setFormStatus(event.target.value as "active" | "disabled")}
                  value={formStatus}
                >
                  <option value="active">启用</option>
                  <option value="disabled">停用</option>
                </select>
              </div>
            </div>

            {formDataScope === DATA_SCOPES.CUSTOM ? (
              <div className="space-y-1.5">
                <div className="text-sm font-medium">自定义数据范围部门（多选）</div>
                <DeptTreeSelect
                  mode="multiple"
                  nodes={deptTreeOptions}
                  onChange={setFormCustomDeptIds}
                  value={formCustomDeptIds}
                />
              </div>
            ) : null}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">功能权限树</span>
                <span className="text-xs text-muted-foreground">
                  已勾选 {formPermCodes.length} 项
                </span>
              </div>
              <div className="max-h-64 overflow-y-auto rounded-lg border bg-background p-2">
                {renderPermissionNodes(permissionTree, 0)}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                onClick={() => setDialogOpen(false)}
                size="sm"
                type="button"
                variant="outline"
              >
                取消
              </Button>
              <Button disabled={submitting} size="sm" type="submit">
                {submitting ? "保存中..." : "保存角色"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确认删除角色「${deleteTarget.name}」吗？若该角色仍绑定了用户，操作将被拒绝。`
            : undefined
        }
        loading={deleteSubmitting}
        onConfirm={handleConfirmDelete}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
        open={Boolean(deleteTarget)}
        title="删除角色"
        variant="destructive"
      />
    </div>
  );
}
