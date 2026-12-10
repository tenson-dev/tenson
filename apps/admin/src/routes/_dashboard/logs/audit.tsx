import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { AUDIT_ACTION_MODULES, PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Checkbox } from "@workspace/ui/components/checkbox";
import { useState } from "react";

import {
  AuditDiffSheet,
  getHttpStatusBadgeVariant,
} from "../../../components/logs/audit-diff-sheet";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminDateTime } from "../../../lib/date";
import {
  booleanStringFilter,
  defineTableSearch,
  intRangeFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table-search";

type AuditLogItem = ApiComponents["schemas"]["AuditLogItem"];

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
  beforeLoad: requirePermission(PERMISSIONS.LOG_AUDIT_LIST),
  component: AuditLogsPage,
});

function AuditLogsPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = auditTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const auditQuery = $api.useQuery("get", "/api/logs/audit", {
    params: { query },
  });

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
      header: "操作人",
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
    createActionsColumn<AuditLogItem>({
      header: "操作",
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: "查看详情",
          onSelect: (targetRow) => {
            setSelectedLogId(targetRow.original.id);
            setSheetOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <AdminPage
      description="只读审计系统所有写操作与敏感查看记录，支持追溯模拟登录（Impersonation）操作人归属与核心实体 Before / After Diff。"
      title="操作审计日志"
    >
      <ServerDataTable
        columns={columns}
        data={auditQuery.data?.items}
        errorMessage="加载操作审计日志失败，请稍后重试。"
        filters={
          <>
            <DataTableFacetedFilter
              columnId="action"
              options={AUDIT_ACTION_MODULES}
              selectionMode="single"
              showCounts={false}
              title="操作模块"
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
            <LogDateRangeFilter
              endAt={search.endAt}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={auditQuery.isError}
        loading={auditQuery.isPending}
        onRetry={() => void auditQuery.refetch()}
        searchAriaLabel="搜索操作人、动作编码、路径或 IP"
        searchPlaceholder="搜索操作人、动作、路径或 IP…"
        tableState={tableState}
        total={auditQuery.data?.total}
      />

      <AuditDiffSheet logId={selectedLogId} onOpenChange={setSheetOpen} open={sheetOpen} />
    </AdminPage>
  );
}
