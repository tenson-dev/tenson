import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents, ApiPaths } from "@tenson/api-client";
import { AUDIT_LOG_EXPORT_COLUMNS, getAuditActionModules, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
  DataTableSearchInput,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Checkbox } from "@tenson/ui/components/checkbox";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/chat/page-context";
import { Can } from "../../../components/auth/can";
import {
  AuditDiffSheet,
  getHttpStatusBadgeVariant,
} from "../../../components/logs/audit-diff-sheet";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { TableExportButton } from "../../../components/table/table-export-button";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { useBinaryDownload } from "../../../lib/api/file-transfer";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import { isDemoModulesEnabled } from "../../../lib/runtime/demo-modules";
import {
  booleanStringFilter,
  defineTableSearch,
  enumFilter,
  intRangeFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table/table-search";

type AuditLogItem = ApiComponents["schemas"]["AuditLogItem"];
type AuditLogExportRequest =
  ApiPaths["/api/logs/audit/export"]["post"]["requestBody"]["content"]["application/json"];

const statusCodeFilter = intRangeFilter(100, 599);
const AUDIT_STATUS_CODES = ["200", "201", "202", "400", "403", "404", "409", "429", "500"] as const;

const auditTableSearch = defineTableSearch({
  sortBy: ["createdAt", "durationMs", "statusCode"] as const,
  defaultSortBy: "createdAt",
  columnFilters: ["action", "statusCode", "actorType"],
  filters: {
    actorType: enumFilter(["user", "agent"]),
    interruptId: stringFilter,
    keyword: stringFilter,
    action: stringFilter,
    impersonatedOnly: booleanStringFilter,
    statusCode: statusCodeFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/logs/audit")({
  validateSearch: auditTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.LOG_AUDIT_LIST),
  component: AuditLogsPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.auditLogs") }],
  }),
});

function AuditLogsPage() {
  const t = useTranslations("operations");
  const moduleLabel = useTranslations("auditModules");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = auditTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  useRegisterAgentPageContext({
    pageKey: "logs.audit",
    title: t("auditLogs"),
    filters: {
      keyword: search.keyword,
      actorType: search.actorType,
      action: search.action,
      statusCode: search.statusCode,
      impersonatedOnly: search.impersonatedOnly,
      startAt: search.startAt,
      endAt: search.endAt,
    },
    selectedIds,
  });

  const auditQuery = $api.useQuery("get", "/api/logs/audit", {
    params: { query },
  });
  const canExport = useHasPermission(PERMISSIONS.LOG_AUDIT_EXPORT);
  const exportDownload = useBinaryDownload();
  const exportOptions = {
    pageColumns: AUDIT_LOG_EXPORT_COLUMNS,
    pending: exportDownload.pending,
    onExport: ({ rows, columns }: Pick<AuditLogExportRequest, "rows" | "columns">) => {
      const { page: _page, pageSize: _pageSize, ...restFilters } = query;
      const filters: AuditLogExportRequest["filters"] = {
        ...restFilters,
        sortBy: restFilters.sortBy ?? "createdAt",
        sortOrder: restFilters.sortOrder ?? "desc",
      };
      return exportDownload.download({
        url: "/api/logs/audit/export",
        exportBody: { filters, rows, columns } satisfies AuditLogExportRequest,
        fallbackFileName: t("auditExportFileName"),
        errorPrefix: t("auditExportFailed"),
      });
    },
  };

  const [selectedLogId, setSelectedLogId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const columns: DataTableColumnDefList<AuditLogItem> = [
    {
      accessorKey: "createdAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("time")} />,
      meta: { label: t("time") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      id: "actor",
      header: t("actor"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium">
                {item.userName ?? item.username ?? item.userId ?? t("system")}
              </span>
              {item.username ? (
                <span className="text-[11px] text-muted-foreground">@{item.username}</span>
              ) : null}
              {item.userArchived ? (
                <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
              ) : null}
            </div>
            {item.impersonatedBy ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <DictBadge variant="warning">
                  {t("impersonatedBy", {
                    name:
                      item.impersonatedByName ?? item.impersonatedByUsername ?? item.impersonatedBy,
                  })}
                </DictBadge>
                {item.impersonatedByArchived ? (
                  <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "actorType",
      header: t("actorType"),
      enableSorting: false,
      cell: ({ row }) => t(row.original.actorType === "agent" ? "actorAgent" : "actorUser"),
    },
    {
      accessorKey: "interruptId",
      header: t("interruptId"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="font-mono text-xs select-all">{row.original.interruptId ?? "—"}</span>
      ),
    },
    {
      accessorKey: "action",
      header: t("actionCode"),
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">
            {row.original.action}
          </code>
          {row.original.hasDiff ? <DictBadge variant="info">{t("hasChanges")}</DictBadge> : null}
        </div>
      ),
    },
    {
      id: "request",
      header: t("endpoint"),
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
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("statusCode")} />,
      meta: { label: t("statusCode") },
      cell: ({ row }) => (
        <DictBadge variant={getHttpStatusBadgeVariant(row.original.statusCode)}>
          {row.original.statusCode}
        </DictBadge>
      ),
    },
    {
      accessorKey: "durationMs",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("duration")} />,
      meta: { label: t("duration") },
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatNumber(row.original.durationMs, { style: "unit", unit: "millisecond" })}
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
    createActionsColumn<AuditLogItem>({
      rowLabel: ({ original }) => `${original.action} (#${original.id})`,
      header: t("actions"),
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: t("viewDetails"),
          onSelect: (targetRow) => {
            setSelectedLogId(targetRow.original.id);
            setSheetOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <AdminPage description={t("auditDescription")} title={t("auditLogs")}>
      <ServerDataTable
        columns={columns}
        data={auditQuery.data?.items}
        errorMessage={t("auditLogsLoadFailed")}
        filters={
          <>
            <DataTableFacetedFilter
              columnId="actorType"
              options={[
                { value: "user", label: t("actorUser") },
                { value: "agent", label: t("actorAgent") },
              ]}
              selectionMode="single"
              showCounts={false}
              title={t("actorType")}
            />
            <DataTableSearchInput
              className="w-40"
              aria-label={t("interruptId")}
              placeholder={t("interruptId")}
              value={search.interruptId ?? ""}
              onValueChange={(value) => updateSearch({ page: 1, interruptId: value || undefined })}
            />
            <DataTableFacetedFilter
              columnId="action"
              options={getAuditActionModules({ includeDemoModules: isDemoModulesEnabled() }).map(
                ({ value }) => ({
                  value,
                  label: moduleLabel(value),
                }),
              )}
              selectionMode="single"
              showCounts={false}
              title={t("module")}
            />
            <DataTableFacetedFilter
              columnId="statusCode"
              options={AUDIT_STATUS_CODES.map((value) => ({
                value,
                label: t(`httpStatus${value}`),
              }))}
              selectionMode="single"
              showCounts={false}
              title={t("statusCode")}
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
              {t("impersonationOnly")}
            </label>
            <LogDateRangeFilter
              endAt={search.endAt}
              endBefore={search.endBefore}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={auditQuery.isError}
        loading={auditQuery.isPending}
        onRetry={() => void auditQuery.refetch()}
        searchAriaLabel={t("auditSearchLabel")}
        searchPlaceholder={t("auditSearchPlaceholder")}
        toolbarActions={
          <Can permission={PERMISSIONS.LOG_AUDIT_EXPORT}>
            <TableExportButton {...exportOptions} rows={{ kind: "filtered" }} />
          </Can>
        }
        selection={
          canExport
            ? {
                onSelectedRowIdsChange: setSelectedIds,
                selectRowLabel: (item) => t("auditSelectRow", { id: item.id }),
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
        total={auditQuery.data?.total}
      />

      <AuditDiffSheet logId={selectedLogId} onOpenChange={setSheetOpen} open={sheetOpen} />
    </AdminPage>
  );
}
