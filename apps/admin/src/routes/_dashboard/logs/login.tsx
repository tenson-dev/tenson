import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { Input } from "@workspace/ui/components/input";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { $api } from "../../../lib/api";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime, toLocalDateInputValue, toLocalDayBoundaryIso } from "../../../lib/date";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table-search";

type LoginLogItem = ApiComponents["schemas"]["LoginLogItem"];
const EMPTY_LOGIN_LOGS: LoginLogItem[] = [];

const loginStatusFilter = enumFilter(["success", "failure"] as const);

const loginTableSearch = defineTableSearch({
  sortBy: ["createdAt", "status"] as const,
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    status: loginStatusFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/logs/login")({
  validateSearch: loginTableSearch.validateSearch,
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.LOG_LOGIN_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: LoginLogsPage,
});

function LoginLogsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, tableState, updateSearch } = loginTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const loginLogsQuery = $api.useQuery("get", "/api/logs/login", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.status ? { status: search.status } : {}),
        ...(search.startAt ? { startAt: search.startAt } : {}),
        ...(search.endAt ? { endAt: search.endAt } : {}),
        ...(search.sortBy ? { sortBy: search.sortBy, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const items = loginLogsQuery.data?.items ?? EMPTY_LOGIN_LOGS;

  const columns: DataTableColumnDefList<LoginLogItem> = [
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
      accessorKey: "username",
      header: "登录用户",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.username}</div>
          {row.original.userName ? (
            <div className="text-[11px] text-muted-foreground">{row.original.userName}</div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: ({ column }) => <DataTableColumnHeader column={column} title="结果" />,
      meta: { label: "结果" },
      cell: ({ row }) => <DictTag code={DICT_CODES.LOGIN_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "failReason",
      header: "失败原因",
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className="block max-w-xs truncate text-xs text-muted-foreground"
          title={row.original.failReason ?? undefined}
        >
          {row.original.failReason ?? "-"}
        </span>
      ),
    },
    {
      accessorKey: "ip",
      header: "来源 IP",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">{row.original.ip ?? "-"}</span>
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
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">登录日志</h1>
        <p className="text-xs text-muted-foreground">
          只读查看用户认证成功与失败审计记录（含失败原因、来源 IP 与客户端信息）。
        </p>
      </div>

      {loginLogsQuery.isError ? (
        <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
          <span>加载登录日志失败，请稍后重试。</span>
          <Button
            onClick={() => void loginLogsQuery.refetch()}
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
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={loginLogsQuery.isPending}
        manualFiltering
        manualPagination
        manualSorting
        rowCount={loginLogsQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch
              aria-label="搜索用户名、IP 或失败原因"
              placeholder="搜索用户名、IP 或失败原因…"
            />
            <DataTableDictionaryFilter
              code={DICT_CODES.LOGIN_STATUS}
              columnId="status"
              title="登录结果"
            />
            <Input
              aria-label="开始日期"
              className="h-8 w-auto text-xs md:text-xs"
              onValueChange={(value) =>
                updateSearch({ page: 1, startAt: toLocalDayBoundaryIso(value, "start") })
              }
              type="date"
              value={toLocalDateInputValue(search.startAt)}
            />
            <Input
              aria-label="结束日期"
              className="h-8 w-auto text-xs md:text-xs"
              onValueChange={(value) =>
                updateSearch({ page: 1, endAt: toLocalDayBoundaryIso(value, "end") })
              }
              type="date"
              value={toLocalDateInputValue(search.endAt)}
            />
          </div>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>
    </div>
  );
}
