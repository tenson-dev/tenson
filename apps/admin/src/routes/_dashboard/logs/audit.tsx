import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { PERMISSIONS } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { Input } from "@workspace/ui/components/input";
import { useState } from "react";

import {
  AuditDiffSheet,
  getHttpStatusBadgeVariant,
} from "../../../components/logs/audit-diff-sheet";
import { $api } from "../../../lib/api";
import { evaluatePermissionGuard } from "../../../lib/authz";
import { formatDateTime, toLocalDateInputValue, toLocalDayBoundaryIso } from "../../../lib/date";
import {
  booleanStringFilter,
  defineTableSearch,
  intRangeFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table-search";

type AuditLogItem = ApiComponents["schemas"]["AuditLogItem"];
const EMPTY_AUDIT_LOGS: AuditLogItem[] = [];

const statusCodeFilter = intRangeFilter(100, 599);
const AUDIT_STATUS_CODES = [
  { label: "200 成功", value: "200" },
  { label: "201 创建成功", value: "201" },
  { label: "400 参数错误", value: "400" },
  { label: "403 拒绝访问", value: "403" },
  { label: "404 不存在", value: "404" },
  { label: "409 冲突", value: "409" },
  { label: "429 限流", value: "429" },
  { label: "500 服务异常", value: "500" },
] as const;

const auditTableSearch = defineTableSearch({
  sortBy: ["createdAt", "durationMs", "statusCode"] as const,
  columnFilters: ["action", "statusCode"],
  filters: {
    keyword: stringFilter,
    action: stringFilter,
    impersonatedOnly: booleanStringFilter,
    statusCode: statusCodeFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/logs/audit")({
  validateSearch: auditTableSearch.validateSearch,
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
  const { search, tableState, updateSearch } = auditTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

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
        ...(search.sortBy ? { sortBy: search.sortBy, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const items = auditQuery.data?.items ?? EMPTY_AUDIT_LOGS;
  const [selectedLogId, setSelectedLogId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const columns: DataTableColumnDefList<AuditLogItem> = [
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="操作时间" />,
      meta: { label: "操作时间" },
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
      header: ({ column }) => <DataTableColumnHeader column={column} title="状态码" />,
      meta: { label: "状态码" },
      cell: ({ row }) => (
        <DictBadge variant={getHttpStatusBadgeVariant(row.original.statusCode)}>
          {row.original.statusCode}
        </DictBadge>
      ),
    },
    {
      accessorKey: "durationMs",
      header: ({ column }) => <DataTableColumnHeader column={column} title="耗时" />,
      meta: { label: "耗时" },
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
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={auditQuery.isPending}
        manualFiltering
        manualPagination
        manualSorting
        rowCount={auditQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch
              aria-label="搜索操作人、路径或 IP"
              placeholder="搜索操作人、路径或 IP…"
            />
            <DataTableSearch
              aria-label="按动作编码筛选"
              className="max-w-48"
              columnId="action"
              placeholder="动作编码（如 system:user）"
            />
            <DataTableFacetedFilter
              columnId="statusCode"
              options={AUDIT_STATUS_CODES}
              selectionMode="single"
              showCounts={false}
              title="状态码"
            />
            <label
              className="inline-flex h-8 items-center gap-2 text-xs"
              htmlFor="audit-impersonated-only"
            >
              <Checkbox
                checked={search.impersonatedOnly === "true"}
                id="audit-impersonated-only"
                onCheckedChange={(checked) =>
                  updateSearch({ page: 1, impersonatedOnly: checked === true ? "true" : undefined })
                }
              />
              仅看模拟登录
            </label>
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

      <AuditDiffSheet logId={selectedLogId} onOpenChange={setSheetOpen} open={sheetOpen} />
    </div>
  );
}
