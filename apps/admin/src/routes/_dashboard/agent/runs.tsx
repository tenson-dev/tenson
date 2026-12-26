import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Alert, AlertDescription } from "@tenson/ui/components/alert";
import { Badge } from "@tenson/ui/components/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useTranslations } from "use-intl";

import { ApprovalInbox } from "../../../components/agent/approval-inbox";
import { AutomationSource } from "../../../components/agent/automation-source";
import { EvaluationDatasets } from "../../../components/agent/evaluation-datasets";
import { QualityOverview } from "../../../components/agent/quality-overview";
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
import { requirePermission, useHasPermission } from "../../../lib/authz";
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
  columnFilters: ["status", "hasInterrupts", "source"],
  filters: {
    view: enumFilter(["quality", "datasets", "approvals"] as const),
    approvalStatus: enumFilter(["pending", "expired", "all"] as const),
    interruptId: stringFilter,
    runId: stringFilter,
    agentId: stringFilter,
    modelId: stringFilter,
    source: enumFilter(["feedback", "rule", "judge"] as const),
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

type ConsoleProps = {
  impersonated?: boolean;
  rawSearch: AgentRunsSearch;
  onNavigate: (update: (prev: AgentRunsSearch) => AgentRunsSearch, replace?: boolean) => void;
};
function PendingCount() {
  const count = $api.useQuery(
    "get",
    "/api/agents/approvals",
    { params: { query: { status: "pending", page: 1, pageSize: 1 } } },
    { refetchInterval: 30000 },
  );
  return count.data?.total ? <Badge variant="secondary">{count.data.total}</Badge> : null;
}
export function AgentRunsConsole({ impersonated, rawSearch, onNavigate }: ConsoleProps) {
  const t = useTranslations("agent.runs");
  const labels = useTranslations("agent.evaluations");
  const canList = useHasPermission(PERMISSIONS.AGENT_EVALUATION_LIST);
  if (impersonated)
    return (
      <AdminPage title={t("title")}>
        <Alert>
          <AlertDescription>{t("impersonationBlocked")}</AlertDescription>
        </Alert>
      </AdminPage>
    );
  const view = rawSearch.view === "datasets" && !canList ? "runs" : (rawSearch.view ?? "runs");
  return (
    <AdminPage title={t("title")} description={view === "runs" ? t("description") : undefined}>
      <Tabs
        value={view}
        onValueChange={(value) =>
          onNavigate(() => agentRunsTableSearch.validateSearch({ view: value }))
        }
        className="min-w-0 gap-4"
      >
        <TabsList variant="line" aria-label={t("title")}>
          <TabsTrigger value="runs">{labels("runs")}</TabsTrigger>
          <TabsTrigger value="approvals">
            {t("inbox.title")}
            <PendingCount />
          </TabsTrigger>
          <TabsTrigger value="quality">{labels("quality")}</TabsTrigger>
          {canList && <TabsTrigger value="datasets">{labels("datasets")}</TabsTrigger>}
        </TabsList>
        <TabsContent value="approvals">
          {view === "approvals" && (
            <ApprovalInbox controls={agentRunsTableSearch.createControls(rawSearch, onNavigate)} />
          )}
        </TabsContent>
        <TabsContent value="runs">
          {view === "runs" && <RunList rawSearch={rawSearch} onNavigate={onNavigate} />}
        </TabsContent>
        <TabsContent value="quality">
          {view === "quality" && (
            <QualityOverview
              controls={agentRunsTableSearch.createControls(rawSearch, onNavigate)}
            />
          )}
        </TabsContent>
        <TabsContent value="datasets">{view === "datasets" && <EvaluationDatasets />}</TabsContent>
      </Tabs>
    </AdminPage>
  );
}
function RunList({ rawSearch, onNavigate }: ConsoleProps) {
  const t = useTranslations("agent.runs");
  const auto = useTranslations("agent.automations");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const {
    search,
    query: { runId, ...query },
    tableState,
    updateSearch,
  } = agentRunsTableSearch.createControls(rawSearch, onNavigate);

  const runsQuery = $api.useQuery("get", "/api/agent/runs", {
    params: { query },
  });

  function openRunDetail(runId: string) {
    updateSearch({ runId });
  }

  const columns: DataTableColumnDefList<AgentRunItem> = [
    {
      accessorKey: "startedAt",
      size: 116,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("colStartedAt")} />,
      meta: { label: t("colStartedAt") },
      cell: ({ row }) => (
        <time
          dateTime={row.original.startedAt}
          className="grid gap-0.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >
          <span>{formatDateTime(row.original.startedAt, "P")}</span>
          <span>{formatDateTime(row.original.startedAt, "pp")}</span>
        </time>
      ),
    },
    {
      accessorKey: "status",
      size: 112,
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("colStatus")} />,
      meta: { label: t("colStatus") },
      cell: ({ row }) => (
        <DictBadge
          className="max-w-full whitespace-normal"
          variant={getAgentRunStatusVariant(row.original.status)}
        >
          {t(getAgentRunStatusLabelKey(row.original.status))}
        </DictBadge>
      ),
    },
    {
      id: "thread",
      size: 272,
      header: t("colThread"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div className="space-y-1">
            <button
              className={
                item.triggerType
                  ? "block max-w-full truncate text-left font-mono text-xs text-foreground hover:underline"
                  : "block max-w-full truncate text-left font-medium text-foreground hover:underline"
              }
              onClick={() => openRunDetail(item.runId)}
              title={item.triggerType ? item.threadId : item.threadTitle}
              type="button"
            >
              {item.triggerType ? item.threadId : item.threadTitle.trim() || t("untitledThread")}
            </button>
            <code className="block font-mono text-[11px] wrap-anywhere whitespace-normal text-muted-foreground">
              {item.runId}
            </code>
            <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
              {item.definitionVersionNumber !== null && (
                <Badge variant="secondary">{`v${item.definitionVersionNumber}`}</Badge>
              )}
              {item.threadDeleted && <Badge variant="outline">{t("deleted")}</Badge>}
            </div>
          </div>
        );
      },
    },
    {
      id: "automation",
      size: 100,
      header: auto("source"),
      meta: { cellClassName: "wrap-anywhere whitespace-normal" },
      enableSorting: false,
      cell: ({ row }) => <AutomationSource run={row.original} />,
    },
    {
      id: "actor",
      size: 104,
      header: t("colActor"),
      meta: { cellClassName: "wrap-anywhere whitespace-normal" },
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
      size: 108,
      header: t("colDepartment"),
      meta: { cellClassName: "wrap-anywhere whitespace-normal" },
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-xs text-muted-foreground">{row.original.deptName ?? "—"}</span>
      ),
    },
    {
      accessorKey: "finishedAt",
      size: 108,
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
      size: 116,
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
      size: 100,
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
    <>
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

      <AgentRunDetailSheet
        onSelectRun={openRunDetail}
        onOpenChange={(open) => {
          if (!open) updateSearch({ runId: undefined });
        }}
        open={!!runId}
        runId={runId ?? null}
      />
    </>
  );
}

function AgentRunsRoutePage() {
  const { session } = Route.useRouteContext();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  return (
    <AgentRunsConsole
      impersonated={session.impersonatedBy !== null}
      onNavigate={(update, replace) => {
        void navigate({ search: update, replace });
      }}
      rawSearch={rawSearch}
    />
  );
}
