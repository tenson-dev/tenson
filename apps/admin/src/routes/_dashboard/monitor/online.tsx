import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { buildTree, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import { DataTable } from "@workspace/ui/components/data-table";
import { DeptTreeSelect } from "@workspace/ui/components/dept-tree-select";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard, useAuthz } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  booleanStringFilter,
  defineTableSearch,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

type OnlineSessionItem = ApiComponents["schemas"]["OnlineSessionItem"];
type DepartmentItem = ApiComponents["schemas"]["DepartmentItem"];

const EMPTY_SESSIONS: OnlineSessionItem[] = [];
const EMPTY_DEPARTMENTS: DepartmentItem[] = [];
const ONLINE_INVALIDATE_KEYS = [["get", "/api/monitor/online"]] as const;

const onlineTableSearch = defineTableSearch({
  sortBy: ["createdAt", "expiresAt", "updatedAt"] as const,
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
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.MONITOR_ONLINE_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: OnlineSessionsPage,
});

function OnlineSessionsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const authz = useAuthz();

  const { search, sorting, updateSearch, onPaginationChange, onSortingChange } =
    onlineTableSearch.createControls(rawSearch, (next) => {
      void navigate({ search: next });
    });

  const onlineQuery = $api.useQuery("get", "/api/monitor/online", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.deptId !== undefined ? { deptId: search.deptId } : {}),
        ...(search.impersonatedOnly ? { impersonatedOnly: search.impersonatedOnly } : {}),
        sortBy: search.sortBy ?? "createdAt",
        sortOrder: search.sortOrder,
      },
    },
  });

  const departmentsQuery = $api.useQuery("get", "/api/departments");
  const departments = departmentsQuery.data?.items ?? EMPTY_DEPARTMENTS;
  const deptTreeOptions = useMemo(() => buildTree(departments), [departments]);
  const items = onlineQuery.data?.items ?? EMPTY_SESSIONS;

  const [confirmAction, setConfirmAction] = useState<RevokeConfirmAction | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const revokeAction = useApiAction();

  const handleConfirmRevoke = async () => {
    if (!confirmAction) return;

    if (confirmAction.kind === "session") {
      const target = confirmAction.item;
      await revokeAction.run(
        (api) =>
          api.DELETE("/api/monitor/online/sessions/{sessionId}", {
            params: { path: { sessionId: target.sessionId } },
          }),
        {
          fallbackError: "强退会话失败",
          successMessage: `已强制下线用户「${target.name}」的该会话`,
          invalidateKeys: ONLINE_INVALIDATE_KEYS,
          onSuccess: () => setConfirmOpen(false),
        },
      );
      return;
    }

    const target = confirmAction.item;
    await revokeAction.run(
      (api) =>
        api.DELETE("/api/monitor/online/users/{userId}/sessions", {
          params: { path: { userId: target.userId } },
        }),
      {
        fallbackError: "强退用户全部会话失败",
        successMessage: (data) =>
          `已强制下线用户「${target.name}」的全部 ${data?.revokedCount ?? 0} 个活跃会话`,
        invalidateKeys: ONLINE_INVALIDATE_KEYS,
        onSuccess: () => setConfirmOpen(false),
      },
    );
  };

  const columns: ColumnDef<OnlineSessionItem, unknown>[] = [
    {
      id: "user",
      header: "在线用户",
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">{item.name}</span>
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
          className="block max-w-xs truncate text-xs text-muted-foreground"
          title={row.original.userAgent ?? undefined}
        >
          {row.original.userAgent ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: "登录时间",
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      accessorKey: "expiresAt",
      header: "过期时间",
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.expiresAt)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "操作",
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        const canGovern = !item.isSuperAdmin || Boolean(authz?.isSuperAdmin);
        const isSelfUser = authz?.userId === item.userId;

        if (item.isCurrentSession) {
          return <span className="text-xs text-muted-foreground">当前使用中</span>;
        }
        if (!canGovern) {
          return <span className="text-xs text-muted-foreground">受保护</span>;
        }

        return (
          <Can permission={PERMISSIONS.MONITOR_ONLINE_REVOKE}>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                onClick={() => {
                  setConfirmAction({ kind: "session", item });
                  setConfirmOpen(true);
                }}
                size="xs"
                type="button"
                variant="destructive"
              >
                强退会话
              </Button>
              {!isSelfUser ? (
                <Button
                  onClick={() => {
                    setConfirmAction({ kind: "user", item });
                    setConfirmOpen(true);
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  强退全部
                </Button>
              ) : null}
            </div>
          </Can>
        );
      },
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">在线用户</h1>
          <p className="text-xs text-muted-foreground">
            实时巡检数据范围内的活跃会话（Session），强退后将立即吊销目标会话并通过 SSE
            推送下线弹窗提醒。
          </p>
        </div>
        <Button
          onClick={() => void onlineQuery.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          刷新列表
        </Button>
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
          {onlineQuery.isError ? (
            <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
              <span>加载在线会话失败，请稍后重试。</span>
              <Button
                onClick={() => void onlineQuery.refetch()}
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
            data={items}
            getRowId={(row) => row.sessionId}
            loading={onlineQuery.isPending}
            onPaginationChange={onPaginationChange}
            onSortingChange={onSortingChange}
            pagination={{
              page: onlineQuery.data?.page ?? search.page,
              pageSize: onlineQuery.data?.pageSize ?? search.pageSize,
              total: onlineQuery.data?.total ?? 0,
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
                  updateSearch({ page: 1, keyword: typeof raw === "string" ? raw : "" });
                }}
              >
                <input
                  aria-label="搜索用户名、姓名、邮箱或来源 IP"
                  className="h-8 w-64 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  defaultValue={search.keyword ?? ""}
                  name="keyword"
                  placeholder="搜索用户名、姓名或来源 IP..."
                  type="search"
                />
                <select
                  aria-label="是否仅看模拟登录会话"
                  className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                  onChange={(event) => {
                    updateSearch({
                      page: 1,
                      impersonatedOnly: booleanStringFilter.parse(event.target.value),
                    });
                  }}
                  value={search.impersonatedOnly ?? ""}
                >
                  <option value="">全部会话</option>
                  <option value="true">仅看模拟登录</option>
                </select>
                <Button size="xs" type="submit" variant="outline">
                  搜索
                </Button>
              </form>
            }
          />
        </div>
      </div>

      <ConfirmDialog
        confirmText={confirmAction?.kind === "user" ? "强退全部会话" : "确认强退"}
        description={
          confirmAction?.kind === "user"
            ? `确认强制下线用户「${confirmAction.item.name}」的全部活跃会话吗？对方浏览器将立即收到下线提示。`
            : confirmAction
              ? `确认强制下线用户「${confirmAction.item.name}」的该会话（IP: ${confirmAction.item.ipAddress ?? "-"}）吗？`
              : undefined
        }
        loading={revokeAction.pending}
        onConfirm={handleConfirmRevoke}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
        title={confirmAction?.kind === "user" ? "强退用户全部会话" : "强制下线会话"}
        variant="destructive"
      />
    </div>
  );
}
