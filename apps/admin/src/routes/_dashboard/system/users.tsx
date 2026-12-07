import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { DICT_CODES, PERMISSIONS, SUPER_ADMIN_ROLE_CODE } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@workspace/ui/components/data-table";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import {
  DepartmentFilterSidebar,
  useDepartmentTree,
} from "../../../components/department-filter-sidebar";
import { DictTag } from "../../../components/dict-tag";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { UserImportDialog } from "../../../components/system/user-import-dialog";
import {
  type AssignableRole,
  CreateUserDialog,
  EditUserDialog,
  ResetPasswordDialog,
  RevealPhoneDialog,
  type UserItem,
} from "../../../components/system/user-modals";
import { $api } from "../../../lib/api";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { formatDateTime } from "../../../lib/date";
import {
  buildQueryString,
  parseContentDispositionFileName,
  triggerBrowserBlobDownload,
} from "../../../lib/download";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "../../../lib/query-keys";
import {
  defineTableSearch,
  enumFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

const EMPTY_ROLES: AssignableRole[] = [];

const userStatusFilter = enumFilter(["active", "disabled"] as const);

const usersTableSearch = defineTableSearch({
  sortBy: ["name", "username", "createdAt"] as const,
  defaultSortBy: "createdAt",
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    phone: stringFilter,
    deptId: positiveIntFilter,
    status: userStatusFilter,
  },
});

type UserConfirmAction =
  | { kind: "status"; user: UserItem }
  | { kind: "impersonate"; user: UserItem }
  | { kind: "delete"; user: UserItem };

export const Route = createFileRoute("/_dashboard/system/users")({
  validateSearch: usersTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_USER_LIST),
  component: UsersPage,
});

function UsersPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const queryClient = useQueryClient();
  const authz = useAuthz();
  const canUpdateUser = useHasPermission(PERMISSIONS.SYSTEM_USER_UPDATE);
  const canResetPassword = useHasPermission(PERMISSIONS.SYSTEM_USER_RESET_PASSWORD);
  const canImpersonate = useHasPermission(PERMISSIONS.SYSTEM_USER_IMPERSONATE);
  const canDeleteUser = useHasPermission(PERMISSIONS.SYSTEM_USER_DELETE);
  const { search, query, tableState, updateSearch } = usersTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const usersQuery = $api.useQuery("get", "/api/users", {
    params: { query },
  });

  const { departments, tree: deptTreeOptions } = useDepartmentTree();
  const rolesQuery = $api.useQuery("get", "/api/roles", {
    params: { query: { page: 1, pageSize: 100 } },
  });

  const roles = rolesQuery.data?.items ?? EMPTY_ROLES;
  const assignableRoles = useMemo(
    () => roles.filter((role) => authz?.isSuperAdmin || role.code !== SUPER_ADMIN_ROLE_CODE),
    [roles, authz?.isSuperAdmin],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [createDefaultDeptId, setCreateDefaultDeptId] = useState<number | null>(null);
  const [editTarget, setEditTarget] = useState<UserItem | null>(null);
  const [resetTarget, setResetTarget] = useState<UserItem | null>(null);
  const [revealPhoneTarget, setRevealPhoneTarget] = useState<UserItem | null>(null);
  const userConfirm = useConfirmAction<UserConfirmAction>();

  const openCreateModal = () => {
    setCreateDefaultDeptId(search.deptId ?? authz?.deptId ?? departments[0]?.id ?? null);
    setCreateOpen(true);
  };

  const handleExportUsers = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const qs = buildQueryString({
        keyword: query.keyword,
        phone: query.phone,
        deptId: query.deptId,
        status: query.status,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      });
      const response = await fetch(`/api/users/export${qs}`, {
        method: "GET",
        credentials: "include",
      });
      if (!response.ok) {
        let errorMsg = `导出用户失败（HTTP ${response.status}）`;
        try {
          const payload = (await response.json()) as { message?: string };
          if (payload.message) {
            errorMsg = payload.message;
          }
        } catch {
          // Ignore non-JSON error body.
        }
        toast.error(errorMsg);
        return;
      }

      if (response.status === 202) {
        let totalRowsText = "";
        try {
          const payload = (await response.json()) as {
            job?: { totalRows?: number; fileName?: string };
          };
          if (typeof payload.job?.totalRows === "number") {
            totalRowsText = `（约 ${payload.job.totalRows.toLocaleString()} 条）`;
          }
        } catch {
          // Ignore malformed JSON body.
        }
        await invalidateQueryScope(queryClient, INVALIDATE_SCOPES.exports);
        toast.info(
          `数据量较大${totalRowsText}，已转入后台异步导出。完成后将通过消息提醒，也可在右上角「我的导出记录」查看与下载`,
        );
        return;
      }

      const blob = await response.blob();
      const fileName = parseContentDispositionFileName(
        response.headers.get("content-disposition"),
        "用户列表.xlsx",
      );
      triggerBrowserBlobDownload(blob, fileName);
      toast.success(`已开始下载「${fileName}」`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "导出用户失败，请稍后重试");
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumnDefList<UserItem> = [
    {
      accessorKey: "username",
      header: ({ column }) => <DataTableColumnHeader column={column} title="用户名" />,
      meta: { label: "用户名" },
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
      header: ({ column }) => <DataTableColumnHeader column={column} title="姓名" />,
      meta: { label: "姓名" },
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
      id: "status",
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
      header: ({ column }) => <DataTableColumnHeader column={column} title="创建时间" />,
      meta: { label: "创建时间" },
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    createActionsColumn<UserItem>({
      header: "操作",
      size: 160,
      maxInline: 1,
      emptyContent: (row) => {
        const user = row.original;
        const canMutate = !user.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        return !canMutate ? <span className="text-xs text-muted-foreground">受保护</span> : null;
      },
      actions: (row) => {
        const user = row.original;
        const canMutate = !user.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        if (!canMutate) {
          return [];
        }
        const isSelf = authz?.userId === user.id;
        return [
          {
            id: "edit",
            label: "编辑",
            hidden: !canUpdateUser,
            onSelect: (targetRow) => setEditTarget(targetRow.original),
          },
          {
            id: "toggle-status",
            label: user.banned ? "启用" : "停用",
            hidden: !canUpdateUser || isSelf,
            destructive: !user.banned,
            onSelect: (targetRow) =>
              userConfirm.request({ kind: "status", user: targetRow.original }),
          },
          {
            id: "reset-password",
            label: "重置密码",
            hidden: !canResetPassword,
            onSelect: (targetRow) => setResetTarget(targetRow.original),
          },
          {
            id: "impersonate",
            label: "模拟登录",
            hidden: !canImpersonate || user.isSuperAdmin || user.banned || isSelf,
            onSelect: (targetRow) =>
              userConfirm.request({ kind: "impersonate", user: targetRow.original }),
          },
          { type: "separator" },
          {
            id: "delete",
            label: "删除",
            hidden: !canDeleteUser || user.isSuperAdmin || isSelf,
            destructive: true,
            onSelect: (targetRow) =>
              userConfirm.request({ kind: "delete", user: targetRow.original }),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Can permission={PERMISSIONS.SYSTEM_USER_IMPORT}>
            <Button onClick={() => setImportOpen(true)} size="sm" type="button" variant="outline">
              导入用户
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_USER_EXPORT}>
            <Button
              disabled={exporting}
              onClick={() => {
                void handleExportUsers();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {exporting ? "导出中..." : "导出 Excel"}
            </Button>
          </Can>
          <Can permission={PERMISSIONS.SYSTEM_USER_CREATE}>
            <Button onClick={openCreateModal} size="sm" type="button">
              新增用户
            </Button>
          </Can>
        </div>
      }
      description="读写全链路强制受五级 Data Scope 隔离保护；选中左侧部门自动包含其全部子部门，筛选条件持久化在 URL 中。"
      title="用户管理"
    >
      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <DepartmentFilterSidebar
          nodes={deptTreeOptions}
          onChange={(deptId) => updateSearch({ page: 1, deptId: deptId ?? undefined })}
          value={search.deptId ?? null}
        />

        <ServerDataTable
          columns={columns}
          data={usersQuery.data?.items}
          errorMessage="加载用户列表失败，请稍后重试。"
          filters={
            <DataTableDictionaryFilter
              code={DICT_CODES.USER_STATUS}
              columnId="status"
              title="状态"
            />
          }
          getRowId={(row) => row.id}
          isError={usersQuery.isError}
          loading={usersQuery.isPending}
          onRetry={() => void usersQuery.refetch()}
          searchAriaLabel="搜索用户名、姓名、邮箱或完整手机号"
          searchPlaceholder="搜索用户名、姓名、邮箱或完整手机号…"
          tableState={tableState}
          total={usersQuery.data?.total}
        />
      </div>

      <CreateUserDialog
        assignableRoles={assignableRoles}
        defaultDeptId={createDefaultDeptId}
        deptTreeOptions={deptTreeOptions}
        onOpenChange={setCreateOpen}
        open={createOpen}
      />

      <UserImportDialog onOpenChange={setImportOpen} open={importOpen} />

      <EditUserDialog
        assignableRoles={assignableRoles}
        deptTreeOptions={deptTreeOptions}
        onClose={() => setEditTarget(null)}
        target={editTarget}
      />

      <ResetPasswordDialog onClose={() => setResetTarget(null)} target={resetTarget} />

      <RevealPhoneDialog onClose={() => setRevealPhoneTarget(null)} target={revealPhoneTarget} />

      <ConfirmActionDialog
        confirmText={(action) =>
          action.kind === "delete"
            ? "确认删除"
            : action.kind === "impersonate"
              ? "开始模拟登录"
              : action.user.banned
                ? "确认启用"
                : "确认停用"
        }
        controller={userConfirm}
        description={(action) =>
          action.kind === "delete"
            ? `确认永久删除用户「${action.user.name}」吗？该用户的全部活跃会话将被立即吊销。`
            : action.kind === "impersonate"
              ? `确认以「${action.user.name}」身份进入模拟登录模式吗？`
              : action.user.banned
                ? `确认重新启用用户「${action.user.name}」吗？`
                : `确认停用用户「${action.user.name}」并立即强制下线吗？`
        }
        onConfirm={(action, run) => {
          if (action.kind === "status") {
            const target = action.user;
            const nextBanned = !target.banned;
            return run(
              (api) =>
                api.POST("/api/users/{id}/status", {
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
                invalidateKeys: INVALIDATE_SCOPES.users,
              },
            );
          }

          if (action.kind === "impersonate") {
            const target = action.user;
            return run(
              (api) =>
                api.POST("/api/users/{id}/impersonate", {
                  params: { path: { id: target.id } },
                }),
              {
                fallbackError: "模拟登录失败",
                successMessage: `已切换为「${target.name}」模拟会话`,
                onSuccess: async () => {
                  queryClient.clear();
                  await router.invalidate();
                  await router.navigate({ to: "/" });
                },
              },
            );
          }

          const target = action.user;
          return run(
            (api) =>
              api.DELETE("/api/users/{id}", {
                params: { path: { id: target.id } },
              }),
            {
              fallbackError: "删除用户失败",
              successMessage: `已删除用户「${target.name}」`,
              invalidateKeys: INVALIDATE_SCOPES.users,
            },
          );
        }}
        title={(action) =>
          action.kind === "delete"
            ? "删除用户"
            : action.kind === "impersonate"
              ? "模拟登录"
              : action.user.banned
                ? "启用用户"
                : "停用用户"
        }
        variant={(action) =>
          action.kind === "delete" || (action.kind === "status" && !action.user.banned)
            ? "destructive"
            : "default"
        }
      />
    </AdminPage>
  );
}
