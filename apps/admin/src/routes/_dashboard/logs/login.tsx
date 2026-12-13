import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import { DICT_CODES, PERMISSIONS } from "@workspace/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { LoginLogDetailSheet } from "../../../components/logs/login-log-detail-sheet";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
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

  const loginLogsQuery = $api.useQuery("get", "/api/logs/login", {
    params: { query },
  });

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
        tableState={tableState}
        total={loginLogsQuery.data?.total}
      />

      <LoginLogDetailSheet log={selectedLog} onOpenChange={setSheetOpen} open={sheetOpen} />
    </AdminPage>
  );
}
