import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { DataTable } from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useState } from "react";

import { AuditDiffSheet } from "../../../components/logs/audit-diff-sheet";
import { $api } from "../../../lib/api";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "../../../lib/table-search";

type AuditLogItem = ApiComponents["schemas"]["AuditLogItem"];
const EMPTY_AUDIT_LOGS: AuditLogItem[] = [];

function getStatusVariant(statusCode: number) {
  if (statusCode >= 200 && statusCode < 300) return "success" as const;
  if (statusCode >= 400 && statusCode < 500) return "warning" as const;
  if (statusCode >= 500) return "destructive" as const;
  return "secondary" as const;
}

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

export const Route = createFileRoute("/_dashboard/logs/audit")({
  validateSearch: (search: Record<string, unknown>): SerializedTableSearchParams =>
    serializeTableSearchParams(parseTableSearchParams(search)),
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.LOG_AUDIT_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: AuditLogsPage,
});

function AuditLogsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, sorting, updateSearch, onPaginationChange, onSortingChange } =
    createUrlTableControls(rawSearch, (next) => {
      void navigate({ search: next });
    });

  const sortByParam =
    search.sortBy === "createdAt" ||
    search.sortBy === "durationMs" ||
    search.sortBy === "statusCode"
      ? search.sortBy
      : undefined;

  const auditQuery = $api.useQuery("get", "/api/logs/audit", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.action ? { action: search.action } : {}),
        ...(search.impersonatedOnly ? { impersonatedOnly: search.impersonatedOnly } : {}),
        ...(search.statusCode !== undefined ? { statusCode: search.statusCode } : {}),
        ...(search.startAt ? { startAt: search.startAt } : {}),
        ...(search.endAt ? { endAt: search.endAt } : {}),
        ...(sortByParam ? { sortBy: sortByParam, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const items = auditQuery.data?.items ?? EMPTY_AUDIT_LOGS;
  const [selectedLogId, setSelectedLogId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const columns: ColumnDef<AuditLogItem, unknown>[] = [
    {
      accessorKey: "createdAt",
      header: "操作时间",
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      id: "actor",
      header: "操作用户",
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">
                {item.userName ?? item.username ?? item.userId ?? "系统"}
              </span>
              {item.username ? (
                <span className="text-[11px] text-muted-foreground">@{item.username}</span>
              ) : null}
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
      accessorKey: "action",
      header: "动作编码",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
            {row.original.action}
          </code>
          {row.original.hasDiff ? <DictBadge variant="info">含 Diff</DictBadge> : null}
        </div>
      ),
    },
    {
      id: "request",
      header: "请求接口",
      enableSorting: false,
      cell: ({ row }) => (
        <div
          className="max-w-xs truncate font-mono text-xs text-muted-foreground"
          title={row.original.path}
        >
          <span className="mr-1.5 font-semibold text-foreground">{row.original.method}</span>
          {row.original.path}
        </div>
      ),
    },
    {
      accessorKey: "statusCode",
      header: "状态码",
      cell: ({ row }) => (
        <DictBadge variant={getStatusVariant(row.original.statusCode)}>
          {row.original.statusCode}
        </DictBadge>
      ),
    },
    {
      accessorKey: "durationMs",
      header: "耗时",
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.durationMs} ms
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
      id: "actions",
      header: "操作",
      enableHiding: false,
      enableSorting: false,
      cell: ({ row }) => (
        <Button
          onClick={() => {
            setSelectedLogId(row.original.id);
            setSheetOpen(true);
          }}
          size="xs"
          type="button"
          variant="ghost"
        >
          查看详情
        </Button>
      ),
    },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">操作日志</h1>
        <p className="text-xs text-muted-foreground">
          只读审计系统所有写操作与敏感查看记录，支持追溯模拟登录（Impersonation）操作人归属与核心实体
          Before / After Diff。
        </p>
      </div>

      {auditQuery.isError ? (
        <div className="flex items-center justify-between rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-xs text-destructive">
          <span>加载操作日志失败，请稍后重试。</span>
          <Button
            onClick={() => void auditQuery.refetch()}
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
        loading={auditQuery.isPending}
        onPaginationChange={onPaginationChange}
        onSortingChange={onSortingChange}
        pagination={{
          page: auditQuery.data?.page ?? search.page,
          pageSize: auditQuery.data?.pageSize ?? search.pageSize,
          total: auditQuery.data?.total ?? 0,
        }}
        sorting={sorting}
        toolbar={
          <form
            className="flex flex-wrap items-center gap-2"
            key={`${search.keyword ?? ""}|${search.action ?? ""}`}
            onSubmit={(event) => {
              event.preventDefault();
              const formData = new FormData(event.currentTarget);
              const keyword = formData.get("keyword");
              const action = formData.get("action");
              updateSearch({
                page: 1,
                keyword: typeof keyword === "string" ? keyword : "",
                action: typeof action === "string" ? action : "",
              });
            }}
          >
            <input
              aria-label="搜索操作人、路径或 IP"
              className="h-8 w-52 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              defaultValue={search.keyword ?? ""}
              name="keyword"
              placeholder="搜索操作人、路径或 IP..."
              type="search"
            />
            <input
              aria-label="按动作编码筛选"
              className="h-8 w-44 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              defaultValue={search.action ?? ""}
              name="action"
              placeholder="动作编码（如 system:user）"
              type="search"
            />
            <select
              aria-label="按响应状态码筛选"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                updateSearch({
                  page: 1,
                  statusCode: Number.isInteger(parsed) ? parsed : undefined,
                });
              }}
              value={search.statusCode !== undefined ? String(search.statusCode) : ""}
            >
              <option value="">全部状态码</option>
              <option value="200">200 成功</option>
              <option value="201">201 创建成功</option>
              <option value="400">400 参数错误</option>
              <option value="403">403 拒绝访问</option>
              <option value="404">404 不存在</option>
              <option value="409">409 冲突</option>
              <option value="429">429 限流</option>
              <option value="500">500 服务异常</option>
            </select>
            <select
              aria-label="是否仅看模拟登录操作"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              onChange={(event) => {
                const value = event.target.value;
                updateSearch({
                  page: 1,
                  impersonatedOnly: value === "true" ? "true" : undefined,
                });
              }}
              value={search.impersonatedOnly ?? ""}
            >
              <option value="">全部操作</option>
              <option value="true">仅看模拟登录</option>
            </select>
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

      <AuditDiffSheet logId={selectedLogId} onOpenChange={setSheetOpen} open={sheetOpen} />
    </div>
  );
}
