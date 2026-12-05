import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import type { ColumnDef, SortingState } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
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

type UserItem = ApiComponents["schemas"]["UserItem"];
type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];
type RoleItem = ApiComponents["schemas"]["RoleItem"];

const EMPTY_USERS: UserItem[] = [];
const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const EMPTY_ROLES: RoleItem[] = [];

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
  const search = parseTableSearchParams(rawSearch);
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const queryClient = useQueryClient();
  const authz = useAuthz();

  const sortByParam =
    search.sortBy === "createdAt" || search.sortBy === "name" || search.sortBy === "username"
      ? search.sortBy
      : "createdAt";

  const usersQuery = $api.useQuery("get", "/api/users", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.deptId !== undefined ? { deptId: search.deptId } : {}),
        ...(search.keyword ? { keyword: search.keyword } : {}),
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

  const deptTreeOptions = useMemo(() => buildDeptTree(departments), [departments]);
  const assignableRoles = useMemo(
    () => roles.filter((role) => authz?.isSuperAdmin || role.code !== SUPER_ADMIN_ROLE_CODE),
    [roles, authz],
  );

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState("");
  const [createName, setCreateName] = useState("");
  const [createEmail, setCreateEmail] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createDeptId, setCreateDeptId] = useState<number | null>(null);
  const [createRoleIds, setCreateRoleIds] = useState<number[]>([]);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit modal state
  const [editTarget, setEditTarget] = useState<UserItem | null>(null);
  const [editName, setEditName] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editDeptId, setEditDeptId] = useState<number | null>(null);
  const [editRoleIds, setEditRoleIds] = useState<number[]>([]);
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Reset password modal state
  const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [resetSubmitting, setResetSubmitting] = useState(false);

  // Declarative confirm dialog state (status toggle / impersonate / delete)
  const [confirmAction, setConfirmAction] = useState<
    | { kind: "status"; user: UserItem }
    | { kind: "impersonate"; user: UserItem }
    | { kind: "delete"; user: UserItem }
    | null
  >(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);

  const updateSearch = (patch: Partial<TableSearchParams>) => {
    void navigate({
      search: serializeTableSearchParams({
        ...search,
        ...patch,
      }),
    });
  };

  const invalidateUsers = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["get", "/api/users"] }),
      queryClient.invalidateQueries({ queryKey: ["authz"] }),
    ]);
  };

  const toggleRoleSelection = (
    list: number[],
    setList: (next: number[]) => void,
    roleId: number,
  ) => {
    if (list.includes(roleId)) {
      setList(list.filter((id) => id !== roleId));
    } else {
      setList([...list, roleId]);
    }
  };

  const openCreateModal = () => {
    setCreateUsername("");
    setCreateName("");
    setCreateEmail("");
    setCreatePassword("");
    setCreateDeptId(search.deptId ?? departments[0]?.id ?? null);
    setCreateRoleIds([]);
    setCreateOpen(true);
  };

  const openEditModal = (user: UserItem) => {
    setEditTarget(user);
    setEditName(user.name);
    setEditEmail(user.email);
    setEditDeptId(user.deptId);
    setEditRoleIds([...user.roleIds]);
  };

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!createDeptId) {
      toast.error("请为用户选择归属部门");
      return;
    }
    setCreateSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.POST("/api/users", {
        body: {
          username: createUsername.trim(),
          name: createName.trim(),
          email: createEmail.trim(),
          password: createPassword,
          deptId: createDeptId,
          roleIds: createRoleIds,
        },
      });
      if (!response.ok) {
        toast.error(error?.message || "新增用户失败");
        return;
      }
      toast.success("用户创建成功");
      setCreateOpen(false);
      await invalidateUsers();
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editTarget) return;
    if (!editDeptId) {
      toast.error("请选择归属部门");
      return;
    }
    setEditSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.PATCH("/api/users/{id}", {
        params: { path: { id: editTarget.id } },
        body: {
          name: editName.trim(),
          email: editEmail.trim(),
          deptId: editDeptId,
          roleIds: editRoleIds,
        },
      });
      if (!response.ok) {
        toast.error(error?.message || "更新用户失败");
        return;
      }
      toast.success("用户信息已更新，权限快照已同步刷新");
      setEditTarget(null);
      await invalidateUsers();
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleResetPassword = async (event: FormEvent) => {
    event.preventDefault();
    if (!resetTarget) return;
    setResetSubmitting(true);
    try {
      const { response, error } = await apiFetchClient.POST("/api/users/{id}/reset-password", {
        params: { path: { id: resetTarget.id } },
        body: { newPassword },
      });
      if (!response.ok) {
        toast.error(error?.message || "重置密码失败");
        return;
      }
      toast.success(`已重置用户「${resetTarget.name}」的登录密码`);
      setResetTarget(null);
      setNewPassword("");
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;
    setConfirmSubmitting(true);
    try {
      if (confirmAction.kind === "status") {
        const target = confirmAction.user;
        const nextBanned = !target.banned;
        const { response, error } = await apiFetchClient.POST("/api/users/{id}/status", {
          params: { path: { id: target.id } },
          body: {
            banned: nextBanned,
            ...(nextBanned ? { banReason: "管理员停用" } : {}),
          },
        });
        if (!response.ok) {
          toast.error(error?.message || "状态更新失败");
          return;
        }
        toast.success(
          nextBanned
            ? `已停用用户「${target.name}」并吊销其所有活跃会话`
            : `已启用用户「${target.name}」`,
        );
        setConfirmAction(null);
        await invalidateUsers();
        return;
      }

      if (confirmAction.kind === "impersonate") {
        const target = confirmAction.user;
        const { response, error } = await apiFetchClient.POST("/api/users/{id}/impersonate", {
          params: { path: { id: target.id } },
        });
        if (!response.ok) {
          toast.error(error?.message || "模拟登录失败");
          return;
        }
        setConfirmAction(null);
        queryClient.clear();
        toast.success(`已切换为「${target.name}」模拟会话`);
        await router.invalidate();
        await router.navigate({ to: "/" });
        return;
      }

      const target = confirmAction.user;
      const { response, error } = await apiFetchClient.DELETE("/api/users/{id}", {
        params: { path: { id: target.id } },
      });
      if (!response.ok) {
        toast.error(error?.message || "删除用户失败");
        return;
      }
      toast.success(`已删除用户「${target.name}」`);
      setConfirmAction(null);
      await invalidateUsers();
    } finally {
      setConfirmSubmitting(false);
    }
  };

  const sorting: SortingState = search.sortBy
    ? [{ id: search.sortBy, desc: search.sortOrder === "desc" }]
    : [];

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
        <span
          className={
            row.original.banned
              ? "inline-flex rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-700"
              : "inline-flex rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700"
          }
        >
          {row.original.banned ? "停用" : "正常"}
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
        const user = row.original;
        const canMutate = !user.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        const isSelf = authz?.userId === user.id;

        if (!canMutate) {
          return <span className="text-xs text-muted-foreground">受保护</span>;
        }

        return (
          <div className="flex flex-wrap items-center gap-1">
            <Can permission={PERMISSIONS.SYSTEM_USER_UPDATE}>
              <Button onClick={() => openEditModal(user)} size="xs" type="button" variant="ghost">
                编辑
              </Button>
              {!isSelf ? (
                <Button
                  onClick={() => setConfirmAction({ kind: "status", user })}
                  size="xs"
                  type="button"
                  variant={user.banned ? "outline" : "destructive"}
                >
                  {user.banned ? "启用" : "停用"}
                </Button>
              ) : null}
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_USER_RESET_PASSWORD}>
              <Button
                onClick={() => {
                  setResetTarget(user);
                  setNewPassword("");
                }}
                size="xs"
                type="button"
                variant="ghost"
              >
                重置密码
              </Button>
            </Can>
            <Can permission={PERMISSIONS.SYSTEM_USER_IMPERSONATE}>
              {!user.isSuperAdmin && !user.banned && !isSelf ? (
                <Button
                  onClick={() => setConfirmAction({ kind: "impersonate", user })}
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
                  onClick={() => setConfirmAction({ kind: "delete", user })}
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

        <div className="min-w-0">
          <DataTable
            columns={columns}
            data={users}
            getRowId={(row) => row.id}
            loading={usersQuery.isPending}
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
              page: usersQuery.data?.page ?? search.page,
              pageSize: usersQuery.data?.pageSize ?? search.pageSize,
              total: usersQuery.data?.total ?? 0,
            }}
            sorting={sorting}
            toolbar={
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const formData = new FormData(event.currentTarget);
                  const rawKeyword = formData.get("keyword");
                  const keyword = typeof rawKeyword === "string" ? rawKeyword.trim() : "";
                  updateSearch({ page: 1, keyword: keyword || undefined });
                }}
              >
                <input
                  className="h-8 w-56 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  defaultValue={search.keyword ?? ""}
                  key={search.keyword ?? ""}
                  name="keyword"
                  placeholder="搜索用户名、姓名或邮箱..."
                  type="search"
                />
                <select
                  aria-label="按用户状态筛选"
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
                  onChange={(event) =>
                    updateSearch({ page: 1, status: event.target.value || undefined })
                  }
                  value={search.status ?? ""}
                >
                  <option value="">全部状态</option>
                  <option value="active">正常</option>
                  <option value="disabled">停用</option>
                </select>
                <Button size="xs" type="submit" variant="outline">
                  搜索
                </Button>
              </form>
            }
          />
        </div>
      </div>

      <Dialog onOpenChange={setCreateOpen} open={createOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>新增用户</DialogTitle>
            <DialogDescription>
              新用户必须归属于唯一部门，且仅允许分配当前操作者权限范围内的角色。
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleCreate(event);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-create-username">
                  用户名
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-create-username"
                  onChange={(event) => setCreateUsername(event.target.value)}
                  required
                  value={createUsername}
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-create-name">
                  姓名
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-create-name"
                  onChange={(event) => setCreateName(event.target.value)}
                  required
                  value={createName}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-create-email">
                  邮箱
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-create-email"
                  onChange={(event) => setCreateEmail(event.target.value)}
                  required
                  type="email"
                  value={createEmail}
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-create-password">
                  初始密码（至少 8 位）
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-create-password"
                  minLength={8}
                  onChange={(event) => setCreatePassword(event.target.value)}
                  required
                  type="password"
                  value={createPassword}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-sm font-medium">归属部门（必选）</div>
              <DeptTreeSelect
                mode="single"
                nodes={deptTreeOptions}
                onChange={setCreateDeptId}
                value={createDeptId}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-sm font-medium">分配角色（可多选）</div>
              <div className="flex flex-wrap gap-2 rounded-lg border p-3">
                {assignableRoles.map((role) => (
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs" key={role.id}>
                    <input
                      checked={createRoleIds.includes(role.id)}
                      className="size-3.5 accent-primary"
                      onChange={() => toggleRoleSelection(createRoleIds, setCreateRoleIds, role.id)}
                      type="checkbox"
                    />
                    <span>{role.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                onClick={() => setCreateOpen(false)}
                size="sm"
                type="button"
                variant="outline"
              >
                取消
              </Button>
              <Button disabled={createSubmitting} size="sm" type="submit">
                {createSubmitting ? "创建中..." : "确认新增"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditTarget(null);
        }}
        open={Boolean(editTarget)}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{`编辑用户：${editTarget?.name ?? ""}`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleEdit(event);
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-edit-name">
                  姓名
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-edit-name"
                  onChange={(event) => setEditName(event.target.value)}
                  required
                  value={editName}
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-sm font-medium" htmlFor="user-edit-email">
                  邮箱
                </label>
                <input
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                  id="user-edit-email"
                  onChange={(event) => setEditEmail(event.target.value)}
                  required
                  type="email"
                  value={editEmail}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-sm font-medium">归属部门（调岗将即时刷新权限快照）</div>
              <DeptTreeSelect
                mode="single"
                nodes={deptTreeOptions}
                onChange={setEditDeptId}
                value={editDeptId}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-sm font-medium">分配角色</div>
              <div className="flex flex-wrap gap-2 rounded-lg border p-3">
                {assignableRoles.map((role) => (
                  <label className="flex cursor-pointer items-center gap-1.5 text-xs" key={role.id}>
                    <input
                      checked={editRoleIds.includes(role.id)}
                      className="size-3.5 accent-primary"
                      onChange={() => toggleRoleSelection(editRoleIds, setEditRoleIds, role.id)}
                      type="checkbox"
                    />
                    <span>{role.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button onClick={() => setEditTarget(null)} size="sm" type="button" variant="outline">
                取消
              </Button>
              <Button disabled={editSubmitting} size="sm" type="submit">
                {editSubmitting ? "保存中..." : "保存修改"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setResetTarget(null);
        }}
        open={Boolean(resetTarget)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{`重置密码：${resetTarget?.name ?? ""}`}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              void handleResetPassword(event);
            }}
          >
            <div className="space-y-1.5">
              <label className="block text-sm font-medium" htmlFor="user-reset-password">
                新密码（至少 8 位）
              </label>
              <input
                className="flex h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
                id="user-reset-password"
                minLength={8}
                onChange={(event) => setNewPassword(event.target.value)}
                required
                type="password"
                value={newPassword}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button
                onClick={() => setResetTarget(null)}
                size="sm"
                type="button"
                variant="outline"
              >
                取消
              </Button>
              <Button disabled={resetSubmitting} size="sm" type="submit">
                {resetSubmitting ? "提交中..." : "确认重置"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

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
        loading={confirmSubmitting}
        onConfirm={handleConfirmAction}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setConfirmAction(null);
        }}
        open={Boolean(confirmAction)}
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
