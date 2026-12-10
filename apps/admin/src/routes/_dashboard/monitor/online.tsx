import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";

import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import {
  DepartmentFilterSidebar,
  useDepartmentTree,
} from "../../../components/department-filter-sidebar";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { $api } from "../../../lib/api";
import { requirePermission, useAuthz, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import {
  booleanStringFilter,
  defineTableSearch,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

type OnlineSessionItem = ApiComponents["schemas"]["OnlineSessionItem"];

const onlineTableSearch = defineTableSearch({
  sortBy: ["createdAt", "expiresAt", "updatedAt"] as const,
  defaultSortBy: "createdAt",
  filters: {
    keyword: stringFilter,
    deptId: positiveIntFilter,
    impersonatedOnly: booleanStringFilter,
  },
});

type RevokeConfirmAction =
  | { kind: "session"; item: OnlineSessionItem }
  | { kind: "user"; item: OnlineSessionItem };

export const Route = createFileRoute("/_dashboard/monitor/online")({
  validateSearch: onlineTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_ONLINE_LIST),
  component: OnlineSessionsPage,
});

function OnlineSessionsPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();
  const canRevokeOnline = useHasPermission(PERMISSIONS.MONITOR_ONLINE_REVOKE);

  const { search, query, tableState, updateSearch } = onlineTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const onlineQuery = $api.useQuery("get", "/api/monitor/online", {
    params: { query },
  });

  const { tree: deptTreeOptions } = useDepartmentTree();
  const revokeConfirm = useConfirmAction<RevokeConfirmAction>();

  const columns: DataTableColumnDefList<OnlineSessionItem> = [
    {
      id: "user",
      header: "在线用户",
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium whitespace-nowrap">{item.name}</span>
              {item.username ? (
                <span className="text-xs text-muted-foreground">@{item.username}</span>
              ) : null}
              {item.isSuperAdmin ? (
                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                  超管
                </span>
              ) : null}
              {item.isCurrentSession ? <DictBadge variant="info">当前会话</DictBadge> : null}
            </div>
            {item.impersonatedBy ? (
              <DictBadge variant="warning">
                模拟操作者：
                {item.impersonatedByName ?? item.impersonatedByUsername ?? item.impersonatedBy}
              </DictBadge>
            ) : null}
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
      accessorKey: "ipAddress",
      header: "来源 IP",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.ipAddress ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "userAgent",
      header: "客户端 User-Agent",
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className="block max-w-[160px] truncate text-xs text-muted-foreground"
          title={row.original.userAgent ?? undefined}
        >
          {row.original.userAgent ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="登录时间" />,
      meta: { label: "登录时间" },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      accessorKey: "expiresAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="过期时间" />,
      meta: { label: "过期时间" },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.expiresAt)}
        </span>
      ),
    },
    createActionsColumn<OnlineSessionItem>({
      header: "操作",
      size: 160,
      maxInline: 1,
      emptyContent: (row) => {
        const item = row.original;
        if (item.isCurrentSession) {
          return <span className="text-xs text-muted-foreground">当前使用中</span>;
        }
        const canGovern = !item.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        return !canGovern ? <span className="text-xs text-muted-foreground">受保护</span> : null;
      },
      actions: (row) => {
        const item = row.original;
        const canGovern = !item.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        if (item.isCurrentSession || !canGovern) {
          return [];
        }
        const isSelfUser = authz?.userId === item.userId;
        return [
          {
            id: "revoke-session",
            label: "强退会话",
            hidden: !canRevokeOnline,
            destructive: true,
            onSelect: (targetRow) =>
              revokeConfirm.request({ kind: "session", item: targetRow.original }),
          },
          {
            id: "revoke-user",
            label: "强退全部",
            hidden: !canRevokeOnline || isSelfUser,
            destructive: true,
            onSelect: (targetRow) =>
              revokeConfirm.request({ kind: "user", item: targetRow.original }),
          },
        ];
      },
    }),
  ];

  return (
    <AdminPage
      actions={
        <Button
          onClick={() => void onlineQuery.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          刷新列表
        </Button>
      }
      description="实时巡检数据范围内的活跃会话，强退后将立即吊销目标会话并向对方实时推送下线提醒。"
      title="在线用户"
    >
      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <DepartmentFilterSidebar
          nodes={deptTreeOptions}
          onChange={(deptId) => updateSearch({ page: 1, deptId: deptId ?? undefined })}
          value={search.deptId ?? null}
        />

        <ServerDataTable
          columns={columns}
          data={onlineQuery.data?.items}
          defaultColumnPinning={{ start: [], end: ["actions"] }}
          errorMessage="加载在线会话失败，请稍后重试。"
          filters={
            <label
              className="inline-flex h-8 items-center gap-2 text-xs"
              htmlFor="online-impersonated-only"
            >
              <Checkbox
                checked={search.impersonatedOnly === "true"}
                id="online-impersonated-only"
                onCheckedChange={(checked) =>
                  updateSearch({
                    page: 1,
                    impersonatedOnly: checked === true ? "true" : undefined,
                  })
                }
              />
              仅看模拟登录
            </label>
          }
          getRowId={(row) => row.sessionId}
          isError={onlineQuery.isError}
          loading={onlineQuery.isPending}
          onRetry={() => void onlineQuery.refetch()}
          searchAriaLabel="搜索用户名、姓名、邮箱或来源 IP"
          searchPlaceholder="搜索用户名、姓名或来源 IP…"
          tableState={tableState}
          total={onlineQuery.data?.total}
        />
      </div>

      <ConfirmActionDialog
        confirmText={(action) => (action.kind === "user" ? "强退全部会话" : "确认强退")}
        controller={revokeConfirm}
        description={(action) =>
          action.kind === "user"
            ? `确认强制下线用户「${action.item.name}」的全部活跃会话吗？对方浏览器将立即收到下线提示。`
            : `确认强制下线用户「${action.item.name}」的该会话（IP: ${action.item.ipAddress ?? "-"}）吗？`
        }
        onConfirm={(action, run) => {
          const target = action.item;
          if (action.kind === "session") {
            return run(
              (api) =>
                api.DELETE("/api/monitor/online/sessions/{sessionId}", {
                  params: { path: { sessionId: target.sessionId } },
                }),
              {
                fallbackError: "强退会话失败",
                successMessage: `已强制下线用户「${target.name}」的该会话`,
                invalidateKeys: INVALIDATE_SCOPES.online,
              },
            );
          }

          return run(
            (api) =>
              api.DELETE("/api/monitor/online/users/{userId}/sessions", {
                params: { path: { userId: target.userId } },
              }),
            {
              fallbackError: "强退用户全部会话失败",
              successMessage: (data) =>
                `已强制下线用户「${target.name}」的全部 ${data?.revokedCount ?? 0} 个活跃会话`,
              invalidateKeys: INVALIDATE_SCOPES.online,
            },
          );
        }}
        title={(action) => (action.kind === "user" ? "强退用户全部会话" : "强制下线会话")}
      />
    </AdminPage>
  );
}
