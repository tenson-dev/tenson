import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { useState } from "react";
import { useTranslations } from "use-intl";

import {
  AgentRunDetailSheet,
  type AgentRunItem,
  getAgentRunStatusLabelKey,
  getAgentRunStatusVariant,
} from "../../../components/agent/run-detail-sheet";
import { formatAgentRunDuration } from "../../../components/agent/run-duration";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission } from "../../../lib/authz";
import { useAdminDateTime } from "../../../lib/date";
import { useAdminFormat } from "../../../lib/format";
import {
  booleanStringFilter,
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../../lib/table-search";

const AGENT_RUN_STATUSES = ["running", "interrupted", "completed", "failed", "aborted"] as const;

export const agentRunsTableSearch = defineTableSearch({
  sortBy: ["startedAt", "finishedAt", "status"] as const,
  defaultSortBy: "startedAt",
  columnFilters: ["status", "hasInterrupts"],
  filters: {
    keyword: stringFilter,
    status: enumFilter(AGENT_RUN_STATUSES),
    hasInterrupts: booleanStringFilter,
    startAt: isoDateFilter,
    endAt: isoDateFilter,
    endBefore: isoDateFilter,
  },
});

export type AgentRunsSearch = ReturnType<typeof agentRunsTableSearch.validateSearch>;

export const Route = createFileRoute("/_dashboard/agent/runs")({
  validateSearch: agentRunsTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.AGENT_RUN_LIST),
  staticData: { breadcrumb: "agent.runs.title" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "agent.runs.title") }],
  }),
  component: AgentRunsRoutePage,
});

export function AgentRunsConsole({
  rawSearch,
  onNavigate,
}: {
  rawSearch: AgentRunsSearch;
  onNavigate: (update: (prev: AgentRunsSearch) => AgentRunsSearch, replace?: boolean) => void;
}) {
  const t = useTranslations("agent.runs");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const { search, query, tableState, updateSearch } = agentRunsTableSearch.createControls(
    rawSearch,
    onNavigate,
  );

  const runsQuery = $api.useQuery("get", "/api/agents/runs", {
    params: { query },
  });

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  function openRunDetail(runId: string) {
    setSelectedRunId(runId);
    setSheetOpen(true);
  }

  const columns: DataTableColumnDefList<AgentRunItem> = [
    {
      accessorKey: "startedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("colStartedAt")} />,
      meta: { label: t("colStartedAt") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.startedAt)}
        </span>
      ),
    },
    {
      accessorKey: "status",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("colStatus")} />,
      meta: { label: t("colStatus") },
      cell: ({ row }) => (
        <DictBadge variant={getAgentRunStatusVariant(row.original.status)}>
          {t(getAgentRunStatusLabelKey(row.original.status))}
        </DictBadge>
      ),
    },
    {
      id: "thread",
      header: t("colThread"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="max-w-xs space-y-0.5">
            <button
              className="block max-w-full truncate text-left font-medium text-foreground hover:underline"
              onClick={() => openRunDetail(item.runId)}
              type="button"
            >
              {item.threadTitle.trim() || t("untitledThread")}
            </button>
            <div
              className="truncate font-mono text-[11px] text-muted-foreground"
              title={item.runId}
            >
              {item.runId}
            </div>
          </div>
        );
      },
    },
    {
      id: "actor",
      header: t("colActor"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium">{item.userName ?? item.username ?? item.userId}</span>
            {item.username ? (
              <span className="text-[11px] text-muted-foreground">@{item.username}</span>
            ) : null}
            {item.userArchived ? (
              <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "deptName",
      header: t("colDepartment"),
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.deptName ?? "—"}</span>
      ),
    },
    {
      accessorKey: "finishedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("colDuration")} />,
      meta: { label: t("colDuration") },
      cell: ({ row }) => (
        <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">
          {formatAgentRunDuration(row.original.durationMs, formatNumber, t("inProgress"))}
        </span>
      ),
    },
    {
      id: "hasInterrupts",
      header: t("colInterrupts"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        if (item.interruptCount === 0) {
          return <span className="text-xs text-muted-foreground">{t("noInterrupts")}</span>;
        }
        return (
          <div className="flex flex-wrap items-center gap-1">
            <DictBadge variant="info">
              {t("interruptTotal", { count: item.interruptCount })}
            </DictBadge>
            {item.pendingInterruptCount > 0 ? (
              <DictBadge variant="warning">
                {t("interruptPending", { count: item.pendingInterruptCount })}
              </DictBadge>
            ) : null}
            {item.approvedInterruptCount > 0 ? (
              <DictBadge variant="success">
                {t("interruptApproved", { count: item.approvedInterruptCount })}
              </DictBadge>
            ) : null}
            {item.rejectedInterruptCount > 0 ? (
              <DictBadge variant="destructive">
                {t("interruptRejected", { count: item.rejectedInterruptCount })}
              </DictBadge>
            ) : null}
            {item.cancelledInterruptCount > 0 ? (
              <DictBadge variant="secondary">
                {t("interruptCancelled", { count: item.cancelledInterruptCount })}
              </DictBadge>
            ) : null}
          </div>
        );
      },
    },
    createActionsColumn<AgentRunItem>({
      header: t("colActions"),
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: t("viewDetail"),
          onSelect: (targetRow) => openRunDetail(targetRow.original.runId),
        },
      ],
    }),
  ];

  return (
    <AdminPage description={t("description")} title={t("title")}>
      <ServerDataTable
        columns={columns}
        data={runsQuery.data?.items}
        errorMessage={t("loadFailed")}
        filters={
          <>
            <DataTableFacetedFilter
              columnId="status"
              options={AGENT_RUN_STATUSES.map((status) => ({
                value: status,
                label: t(getAgentRunStatusLabelKey(status)),
              }))}
              selectionMode="single"
              showCounts={false}
              title={t("filterStatus")}
            />
            <DataTableFacetedFilter
              columnId="hasInterrupts"
              options={[
                { value: "true", label: t("hasInterruptsYes") },
                { value: "false", label: t("hasInterruptsNo") },
              ]}
              selectionMode="single"
              showCounts={false}
              title={t("filterInterrupts")}
            />
            <LogDateRangeFilter
              endAt={search.endAt}
              endBefore={search.endBefore}
              onChange={(patch) => updateSearch({ page: 1, ...patch })}
              startAt={search.startAt}
            />
          </>
        }
        getRowId={(row) => row.runId}
        isError={runsQuery.isError}
        loading={runsQuery.isPending}
        onRetry={() => void runsQuery.refetch()}
        onRowClick={(row) => openRunDetail(row.original.runId)}
        preferenceKey="agent-runs"
        searchAriaLabel={t("searchAriaLabel")}
        searchPlaceholder={t("searchPlaceholder")}
        tableState={tableState}
        total={runsQuery.data?.total}
      />

      <AgentRunDetailSheet onOpenChange={setSheetOpen} open={sheetOpen} runId={selectedRunId} />
    </AdminPage>
  );
}

function AgentRunsRoutePage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <AgentRunsConsole
      onNavigate={(update, replace) => {
        void navigate({ search: update, replace });
      }}
      rawSearch={rawSearch}
    />
  );
}
