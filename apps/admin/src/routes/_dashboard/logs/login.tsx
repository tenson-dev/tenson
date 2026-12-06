import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DataTable } from "@workspace/ui/components/data-table";

import { DictSelect, DictTag } from "../../../components/dict-tag";
import { $api } from "../../../lib/api";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "../../../lib/table-search";

type LoginLogItem = ApiComponents["schemas"]["LoginLogItem"];
const EMPTY_LOGIN_LOGS: LoginLogItem[] = [];

function toLocalDateInputValue(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function toLocalDayBoundaryIso(dateValue: string, edge: "start" | "end"): string | undefined {
  const parts = dateValue.split("-").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n))) return undefined;
  const [year, month, day] = parts as [number, number, number];
  const localDate =
    edge === "start"
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999);
  return Number.isNaN(localDate.getTime()) ? undefined : localDate.toISOString();
}

export const Route = createFileRoute("/_dashboard/logs/login")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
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
  const { search, sorting, updateSearch, onPaginationChange, onSortingChange } =
    createUrlTableControls(rawSearch, (next) => {
      void navigate({ search: next });
    });

  const sortByParam =
    search.sortBy === "createdAt" || search.sortBy === "status" ? search.sortBy : undefined;
  const statusParam =
    search.status === "success" || search.status === "failure" ? search.status : undefined;

  const loginLogsQuery = $api.useQuery("get", "/api/logs/login", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(statusParam ? { status: statusParam } : {}),
        ...(search.startAt ? { startAt: search.startAt } : {}),
        ...(search.endAt ? { endAt: search.endAt } : {}),
        ...(sortByParam ? { sortBy: sortByParam, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const items = loginLogsQuery.data?.items ?? EMPTY_LOGIN_LOGS;

  const columns: ColumnDef<LoginLogItem, unknown>[] = [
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
      header: "结果",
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
        getRowId={(row) => String(row.id)}
        loading={loginLogsQuery.isPending}
        onPaginationChange={onPaginationChange}
        onSortingChange={onSortingChange}
        pagination={{
          page: loginLogsQuery.data?.page ?? search.page,
          pageSize: loginLogsQuery.data?.pageSize ?? search.pageSize,
          total: loginLogsQuery.data?.total ?? 0,
        }}
        sorting={sorting}
        toolbar={
          <form
            className="flex flex-wrap items-center gap-2"
            key={search.keyword ?? ""}
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const keyword = formData.get("keyword");
              updateSearch({
                page: 1,
                keyword: typeof keyword === "string" ? keyword : "",
              });
            }}
          >
            <input
              aria-label="搜索用户名、IP 或失败原因"
              className="h-8 w-56 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              defaultValue={search.keyword ?? ""}
              name="keyword"
              placeholder="搜索用户名、IP 或失败原因..."
              type="search"
            />
            <DictSelect
              allLabel="全部结果"
              ariaLabel="按登录结果筛选"
              code={DICT_CODES.LOGIN_STATUS}
              includeAll
              onChange={(value) => {
                updateSearch({
                  page: 1,
                  status: value || undefined,
                });
              }}
              value={statusParam ?? ""}
            />
            <input
              aria-label="开始日期"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              onChange={(event) => {
                const value = event.target.value;
                updateSearch({
                  page: 1,
                  startAt: value ? toLocalDayBoundaryIso(value, "start") : undefined,
                });
              }}
              type="date"
              value={toLocalDateInputValue(search.startAt)}
            />
            <input
              aria-label="结束日期"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              onChange={(event) => {
                const value = event.target.value;
                updateSearch({
                  page: 1,
                  endAt: value ? toLocalDayBoundaryIso(value, "end") : undefined,
                });
              }}
              type="date"
              value={toLocalDateInputValue(search.endAt)}
            />
            <Button size="xs" type="submit" variant="outline">
              搜索
            </Button>
          </form>
        }
      />
    </div>
  );
}
