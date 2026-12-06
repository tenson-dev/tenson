import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { buildTree, DICT_CODES, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DataTable } from "@workspace/ui/components/data-table";
import { DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import { DictSelect, DictTag } from "../../../components/dict-tag";
import {
  type AssignableRole,
  CreateUserDialog,
  EditUserDialog,
  ResetPasswordDialog,
  RevealPhoneDialog,
  type UserItem,
} from "../../../components/system/user-modals";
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

const EMPTY_USERS: UserItem[] = [];
const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const EMPTY_ROLES: AssignableRole[] = [];
const USER_INVALIDATE_KEYS = [["get", "/api/users"], ["authz"]] as const;

type UserConfirmAction =
  | { kind: "status"; user: UserItem }
  | { kind: "impersonate"; user: UserItem }
  | { kind: "delete"; user: UserItem };

export const Route = createFileRoute("/_dashboard/system/users")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.SYSTEM_USER_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: UsersPage,
});

function UsersPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const queryClient = useQueryClient();
  const authz = useAuthz();
  const { search, sorting, updateSearch, onPaginationChange, onSortingChange } =
    createUrlTableControls(rawSearch, (next) => {
      void navigate({ search: next });
    });

  const sortByParam =
    search.sortBy === "name" || search.sortBy === "username" || search.sortBy === "createdAt"
      ? search.sortBy
      : "createdAt";

  const usersQuery = $api.useQuery("get", "/api/users", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.deptId !== undefined ? { deptId: search.deptId } : {}),
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.phone ? { phone: search.phone } : {}),
        ...(search.status === "active" || search.status === "disabled"
          ? { status: search.status }
          : {}),
        sortBy: sortByParam,
        sortOrder: search.sortOrder,
      },
    },
  });

  const departmentsQuery = $api.useQuery("get", "/api/departments");
  const rolesQuery = $api.useQuery("get", "/api/roles", {
    params: { query: { page: 1, pageSize: 100 } },
  });

  const users = usersQuery.data?.items ?? EMPTY_USERS;
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;
  const roles = rolesQuery.data?.items ?? EMPTY_ROLES;

  const deptTreeOptions = useMemo(() => buildTree(departments), [departments]);
  const assignableRoles = useMemo(
    () => roles.filter((role) => authz?.isSuperAdmin || role.code !== SUPER_ADMIN_ROLE_CODE),
    [roles, authz?.isSuperAdmin],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [createDefaultDeptId, setCreateDefaultDeptId] = useState<number | null>(null);
  const [editTarget, setEditTarget] = useState<UserItem | null>(null);
  const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
  const [revealPhoneTarget, setRevealPhoneTarget] = useState<UserItem | null>(null);
  const [confirmAction, setConfirmAction] = useState<UserConfirmAction | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const confirmApiAction = useApiAction();

  const openCreateModal = () => {
    setCreateDefaultDeptId(search.deptId ?? authz?.deptId ?? departments[0]?.id ?? null);
    setCreateOpen(true);
  };

  const openConfirmModal = (action: UserConfirmAction) => {
    setConfirmAction(action);
    setConfirmOpen(true);
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;

    if (confirmAction.kind === "status") {
      const target = confirmAction.user;
      const nextBanned = !target.banned;
      const ok = await confirmApiAction.run(
        () =>
          apiFetchClient.POST("/api/users/{id}/status", {
            params: { path: { id: target.id } },
            body: {
              banned: nextBanned,
              ...(nextBanned ? { banReason: "管理员停用" } : {}),
            },
          }),
        {
          fallbackError: "状态更新失败",
          successMessage: nextBanned
            ? `已停用用户「${target.name}」并吊销其所有活跃会话`
            : `已启用用户「${target.name}」`,
          invalidateKeys: USER_INVALIDATE_KEYS,
        },
      );
      if (ok) setConfirmOpen(false);
      return;
    }

    if (confirmAction.kind === "impersonate") {
      const target = confirmAction.user;
      await confirmApiAction.run(
        () =>
          apiFetchClient.POST("/api/users/{id}/impersonate", {
            params: { path: { id: target.id } },
          }),
        {
          fallbackError: "模拟登录失败",
          successMessage: `已切换为「${target.name}」模拟会话`,
          onSuccess: async () => {
            setConfirmOpen(false);
            queryClient.clear();
            await router.invalidate();
            await router.navigate({ to: "/" });
          },
        },
      );
      return;
    }

    const target = confirmAction.user;
    const ok = await confirmApiAction.run(
      () =>
        apiFetchClient.DELETE("/api/users/{id}", {
          params: { path: { id: target.id } },
        }),
      {
        fallbackError: "删除用户失败",
        successMessage: `已删除用户「${target.name}」`,
        invalidateKeys: USER_INVALIDATE_KEYS,
      },
    );
    if (ok) setConfirmOpen(false);
  };

  const columns: ColumnDef<UserItem, unknown>[] = [
    {
      accessorKey: "username",
      header: "用户名",
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-medium">
            <span>{row.original.username ?? "-"}</span>
            {row.original.isSuperAdmin ? (
              <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                超管
              </span>
            ) : null}
          </div>
          <div className="text-xs text-muted-foreground">{row.original.email}</div>
        </div>
      ),
    },
    {
      accessorKey: "name",
      header: "姓名",
    },
    {
      accessorKey: "phoneMasked",
      header: "手机号",
      enableSorting: false,
      cell: ({ row }) => {
        const masked = row.original.phoneMasked;
        if (!masked) {
          return <span className="text-xs text-muted-foreground">-</span>;
        }
        return (
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs">{masked}</span>
            <Can permission={PERMISSIONS.SYSTEM_USER_VIEW_PHONE}>
              <Button
                onClick={() => setRevealPhoneTarget(row.original)}
                size="xs"
                type="button"
                variant="ghost"
              >
                查看
              </Button>
            </Can>
          </div>
        );
      },
    },
    {
      accessorKey: "deptName",
      header: "所属部门",
      enableSorting: false,
      cell: ({ row }) => <span className="text-xs">{row.original.deptName ?? "未分配"}</span>,
    },
    {
      id: "roles",
      header: "角色",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {row.original.roleNames.length > 0 ? (
            row.original.roleNames.map((name) => (
              <span
                className="inline-flex rounded-md border bg-muted/40 px-1.5 py-0.5 text-[11px]"
                key={name}
              >
                {name}
              </span>
            ))
          ) : (
            <span className="text-xs text-muted-foreground">无角色</span>
          )}
        </div>
      ),
    },
    {
      accessorKey: "banned",
      header: "状态",
      enableSorting: false,
      cell: ({ row }) => (
        <DictTag
          code={DICT_CODES.USER_STATUS}
          value={row.original.banned ? "disabled" : "active"}
        />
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
        const user = row.original;
        const canMutate = !user.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        const isSelf = authz?.userId === user.id;

        if (!canMutate) {
          return <span className="text-xs text-muted-foreground">受保护</span>;
        }

        return (
          <div className="flex flex-wrap items-center gap-1">
            <Can permission={PERMISSIONS.SYSTEM_USER_UPDATE}>
              <Button onClick={() => setEditTarget(user)} size="xs" type="button" variant="ghost">
                编辑
              </Button>
              {!isSelf ? (
                <Button
                  onClick={() => openConfirmModal({ kind: "status", user })}
                  size="xs"
                  type="button"
                  variant={user.banned ? "outline" : "destructive"}
                >
                  {user.banned ? "启用" : "停用"}
                </Button>
              ) : null}
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_USER_RESET_PASSWORD}>
              <Button onClick={() => setResetTarget(user)} size="xs" type="button" variant="ghost">
                重置密码
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_USER_IMPERSONATE}>
              {!user.isSuperAdmin && !user.banned && !isSelf ? (
                <Button
                  onClick={() => openConfirmModal({ kind: "impersonate", user })}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  模拟登录
                </Button>
              ) : null}
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_USER_DELETE}>
              {!user.isSuperAdmin && !isSelf ? (
                <Button
                  onClick={() => openConfirmModal({ kind: "delete", user })}
                  size="xs"
                  type="button"
                  variant="destructive"
                >
                  删除
                </Button>
              ) : null}
            </Can>
          </div>
        );
      },
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">用户管理</h1>
          <p className="text-xs text-muted-foreground">
            读写全链路强制受五级 Data Scope
            隔离保护；选中左侧部门自动包含其全部子部门，筛选条件持久化在 URL 中。
          </p>
        </div>

        <Can permission={PERMISSIONS.SYSTEM_USER_CREATE}>
          <Button onClick={openCreateModal} size="sm">
            新增用户
          </Button>
        </Can>
      </div>

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <aside className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            按组织部门筛选（含子部门）
          </div>
          <DeptTreeSelect
            allowClear
            mode="single"
            nodes={deptTreeOptions}
            onChange={(deptId) => updateSearch({ page: 1, deptId: deptId ?? undefined })}
            value={search.deptId ?? null}
          />
        </aside>

        <div className="min-w-0 space-y-3">
          {usersQuery.isError ? (
            <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
              <span>加载用户列表失败，请稍后重试。</span>
              <Button
                onClick={() => void usersQuery.refetch()}
                size="xs"
                type="button"
                variant="outline"
              >
                重试
              </Button>
            </div>
          ) : null}
          <DataTable
            columns={columns}
            data={users}
            getRowId={(row) => row.id}
            loading={usersQuery.isPending}
            onPaginationChange={onPaginationChange}
            onSortingChange={onSortingChange}
            pagination={{
              page: usersQuery.data?.page ?? search.page,
              pageSize: usersQuery.data?.pageSize ?? search.pageSize,
              total: usersQuery.data?.total ?? 0,
            }}
            sorting={sorting}
            toolbar={
              <form
                className="flex flex-wrap items-center gap-2"
                key={search.keyword ?? ""}
                onSubmit={(event) => {
                  event.preventDefault();
                  const formData = new FormData(event.currentTarget);
                  const raw = formData.get("keyword");
                  updateSearch({
                    page: 1,
                    keyword: typeof raw === "string" ? raw : "",
                  });
                }}
              >
                <input
                  aria-label="搜索用户名、姓名、邮箱或完整手机号"
                  className="h-8 w-64 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  defaultValue={search.keyword ?? ""}
                  name="keyword"
                  placeholder="搜索用户名、姓名、邮箱或完整手机号..."
                  type="search"
                />
                <DictSelect
                  allLabel="全部状态"
                  ariaLabel="按用户状态筛选"
                  code={DICT_CODES.USER_STATUS}
                  includeAll
                  onChange={(nextStatus) =>
                    updateSearch({ page: 1, status: nextStatus || undefined })
                  }
                  value={search.status ?? ""}
                />
                <Button size="xs" type="submit" variant="outline">
                  搜索
                </Button>
              </form>
            }
          />
        </div>
      </div>

      <CreateUserDialog
        assignableRoles={assignableRoles}
        defaultDeptId={createDefaultDeptId}
        deptTreeOptions={deptTreeOptions}
        key={createOpen ? `create-${createDefaultDeptId ?? 0}` : "create-closed"}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />

      <EditUserDialog
        assignableRoles={assignableRoles}
        deptTreeOptions={deptTreeOptions}
        key={editTarget ? `edit-${editTarget.id}` : "edit-closed"}
        onClose={() => setEditTarget(null)}
        target={editTarget}
      />

      <ResetPasswordDialog
        key={resetTarget ? `reset-${resetTarget.id}` : "reset-closed"}
        onClose={() => setResetTarget(null)}
        target={resetTarget}
      />

      <RevealPhoneDialog
        key={revealPhoneTarget ? `phone-${revealPhoneTarget.id}` : "phone-closed"}
        onClose={() => setRevealPhoneTarget(null)}
        target={revealPhoneTarget}
      />

      <ConfirmDialog
        confirmText={
          confirmAction?.kind === "delete"
            ? "确认删除"
            : confirmAction?.kind === "impersonate"
              ? "开始模拟登录"
              : confirmAction?.user.banned
                ? "确认启用"
                : "确认停用"
        }
        description={
          confirmAction?.kind === "delete"
            ? `确认永久删除用户「${confirmAction.user.name}」吗？该用户的全部活跃会话将被立即吊销。`
            : confirmAction?.kind === "impersonate"
              ? `确认以「${confirmAction.user.name}」身份进入模拟登录模式吗？`
              : confirmAction?.kind === "status"
                ? confirmAction.user.banned
                  ? `确认重新启用用户「${confirmAction.user.name}」吗？`
                  : `确认停用用户「${confirmAction.user.name}」并立即强制下线吗？`
                : undefined
        }
        loading={confirmApiAction.pending}
        onConfirm={handleConfirmAction}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
        title={
          confirmAction?.kind === "delete"
            ? "删除用户"
            : confirmAction?.kind === "impersonate"
              ? "模拟登录"
              : confirmAction?.user.banned
                ? "启用用户"
                : "停用用户"
        }
        variant={
          confirmAction?.kind === "delete" ||
          (confirmAction?.kind === "status" && !confirmAction.user.banned)
            ? "destructive"
            : "default"
        }
      />
    </div>
  );
}
