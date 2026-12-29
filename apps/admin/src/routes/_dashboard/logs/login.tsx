import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents, ApiPaths } from "@tenson/api-client";
import { DICT_CODES, LOGIN_LOG_EXPORT_COLUMNS, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/chat/page-context";
import { Can } from "../../../components/auth/can";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { LoginLogDetailSheet } from "../../../components/logs/login-log-detail-sheet";
import { DataTableDictionaryFilter } from "../../../components/table/data-table-dictionary-filter";
import { DictTag } from "../../../components/table/dict-tag";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { TableExportButton } from "../../../components/table/table-export-button";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { useBinaryDownload } from "../../../lib/api/file-transfer";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useAdminDateTime } from "../../../lib/i18n/date";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table/table-search";

type LoginLogItem = ApiComponents["schemas"]["LoginLogItem"];
type LoginLogExportRequest =
  ApiPaths["/api/logs/login/export"]["post"]["requestBody"]["content"]["application/json"];

const loginStatusFilter = enumFilter(["success", "failure"] as const);

const loginTableSearch = defineTableSearch({
  sortBy: ["createdAt", "status"] as const,
  defaultSortBy: "createdAt",
  columnFilters: ["status"],
  filters: {
    keyword: stringFilter,
    status: loginStatusFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/logs/login")({
  validateSearch: loginTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.LOG_LOGIN_LIST),
  component: LoginLogsPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.loginLogs") }],
  }),
});

function LoginLogsPage() {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = loginTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  useRegisterAgentPageContext({
    pageKey: "logs.login",
    title: t("loginLogs"),
    filters: {
      keyword: search.keyword,
      status: search.status,
      startAt: search.startAt,
      endAt: search.endAt,
    },
    selectedIds,
  });

  const loginLogsQuery = $api.useQuery("get", "/api/logs/login", {
    params: { query },
  });
  const canExport = useHasPermission(PERMISSIONS.LOG_LOGIN_EXPORT);
  const exportDownload = useBinaryDownload();
  const exportOptions = {
    pageColumns: LOGIN_LOG_EXPORT_COLUMNS,
    pending: exportDownload.pending,
    onExport: ({ rows, columns }: Pick<LoginLogExportRequest, "rows" | "columns">) => {
      const { page: _page, pageSize: _pageSize, ...restFilters } = query;
      const filters: LoginLogExportRequest["filters"] = {
        ...restFilters,
        sortBy: restFilters.sortBy ?? "createdAt",
        sortOrder: restFilters.sortOrder ?? "desc",
      };
      return exportDownload.download({
        url: "/api/logs/login/export",
        exportBody: { filters, rows, columns } satisfies LoginLogExportRequest,
        fallbackFileName: t("loginExportFileName"),
        errorPrefix: t("loginExportFailed"),
      });
    },
  };

  const [selectedLog, setSelectedLog] = useState<LoginLogItem | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const columns: DataTableColumnDefList<LoginLogItem> = [
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("signInTime")} />,
      meta: { label: t("signInTime") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      accessorKey: "username",
      header: t("loginUser"),
      enableSorting: false,
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{row.original.username}</span>
            {row.original.userArchived ? (
              <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
            ) : null}
          </div>
          {row.original.userName ? (
            <div className="text-[11px] text-muted-foreground">{row.original.userName}</div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("result")} />,
      meta: { label: t("result") },
      cell: ({ row }) => <DictTag code={DICT_CODES.LOGIN_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "failReason",
      header: t("failureReason"),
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
      header: t("sourceIp"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">{row.original.ip ?? "-"}</span>
      ),
    },
    {
      accessorKey: "userAgent",
      header: t("clientUserAgent"),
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
      rowLabel: ({ original }) => `${original.username} (#${original.id})`,
      header: t("actions"),
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: t("viewDetails"),
          onSelect: (targetRow) => {
            setSelectedLog(targetRow.original);
            setSheetOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <AdminPage description={t("loginDescription")} title={t("loginLogs")}>
      <ServerDataTable
        columns={columns}
        data={loginLogsQuery.data?.items}
        errorMessage={t("loginLogsLoadFailed")}
        filters={
          <>
            <DataTableDictionaryFilter
              code={DICT_CODES.LOGIN_STATUS}
              columnId="status"
              title={t("signInResult")}
            />
            <LogDateRangeFilter
              endAt={search.endAt}
              endBefore={search.endBefore}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={loginLogsQuery.isError}
        loading={loginLogsQuery.isPending}
        onRetry={() => void loginLogsQuery.refetch()}
        searchAriaLabel={t("loginSearchLabel")}
        searchPlaceholder={t("loginSearchPlaceholder")}
        toolbarActions={
          <Can permission={PERMISSIONS.LOG_LOGIN_EXPORT}>
            <TableExportButton {...exportOptions} rows={{ kind: "filtered" }} />
          </Can>
        }
        selection={
          canExport
            ? {
                onSelectedRowIdsChange: setSelectedIds,
                selectRowLabel: (item) => t("loginSelectRow", { id: item.id }),
                actions: (selection) => (
                  <TableExportButton
                    {...exportOptions}
                    rows={{
                      kind: "selected",
                      ids: selection.selectedRows.map((item) => item.id),
                    }}
                  />
                ),
              }
            : undefined
        }
        tableState={tableState}
        total={loginLogsQuery.data?.total}
      />

      <LoginLogDetailSheet log={selectedLog} onOpenChange={setSheetOpen} open={sheetOpen} />
    </AdminPage>
  );
}
