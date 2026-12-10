import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { useState } from "react";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { LoginLogDetailSheet } from "../../../components/logs/login-log-detail-sheet";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminDateTime } from "../../../lib/date";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table-search";

type LoginLogItem = ApiComponents["schemas"]["LoginLogItem"];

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
  beforeLoad: requirePermission(PERMISSIONS.LOG_LOGIN_LIST),
  component: LoginLogsPage,
});

function LoginLogsPage() {
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = loginTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const loginLogsQuery = $api.useQuery("get", "/api/logs/login", {
    params: { query },
  });

  const [selectedLog, setSelectedLog] = useState<LoginLogItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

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
          className="block max-w-50 truncate text-xs text-muted-foreground"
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
          className="block max-w-45 truncate text-xs text-muted-foreground"
          title={row.original.userAgent ?? undefined}
        >
          {row.original.userAgent ?? "-"}
        </span>
      ),
    },
    createActionsColumn<LoginLogItem>({
      header: "操作",
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: "查看详情",
          onSelect: (targetRow) => {
            setSelectedLog(targetRow.original);
            setSheetOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <AdminPage
      description="只读查看用户认证成功与失败审计记录（含失败原因、来源 IP 与客户端信息）。"
      title="登录日志"
    >
      <ServerDataTable
        columns={columns}
        data={loginLogsQuery.data?.items}
        errorMessage="加载登录日志失败，请稍后重试。"
        filters={
          <>
            <DataTableDictionaryFilter
              code={DICT_CODES.LOGIN_STATUS}
              columnId="status"
              title="登录结果"
            />
            <LogDateRangeFilter
              endAt={search.endAt}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={loginLogsQuery.isError}
        loading={loginLogsQuery.isPending}
        onRetry={() => void loginLogsQuery.refetch()}
        searchAriaLabel="搜索用户名、IP 或失败原因"
        searchPlaceholder="搜索用户名、IP 或失败原因…"
        tableState={tableState}
        total={loginLogsQuery.data?.total}
      />

      <LoginLogDetailSheet log={selectedLog} onOpenChange={setSheetOpen} open={sheetOpen} />
    </AdminPage>
  );
}
