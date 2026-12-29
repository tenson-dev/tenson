import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPE_VALUES,
  PERMISSIONS,
  SCHEDULED_JOB_STATUSES,
} from "@tenson/shared";
import {
  createActionsColumn,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { useRegisterAgentPageContext } from "../../../components/agent/chat/page-context";
import { Can } from "../../../components/auth/can";
import { ConfirmActionDialog } from "../../../components/feedback/confirm-action-dialog";
import { RefreshButton } from "../../../components/feedback/refresh-button";
import {
  type JobHandlerDescriptor,
  JobFormDialog,
  type ScheduledJobItem,
} from "../../../components/monitor/job-form-dialog";
import { JobLogsPanel } from "../../../components/monitor/job-logs-panel";
import { rowActionIcons } from "../../../components/table/row-action-icons";
import { AdminPage, ServerDataTable } from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { useApiAction } from "../../../lib/api/api-action";
import { $api } from "../../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table/table-search";

const EMPTY_JOBS: ScheduledJobItem[] = [];
const EMPTY_HANDLERS: JobHandlerDescriptor[] = [];

const JOB_TABS = ["jobs", "logs"] as const;
const JOB_STATUS_VALUES = [SCHEDULED_JOB_STATUSES.ENABLED, SCHEDULED_JOB_STATUSES.PAUSED] as const;

const jobsTableSearch = defineTableSearch({
  sortBy: ["updatedAt", "name", "createdAt", "id"] as const,
  columnFilters: ["status", "handlerKey", "jobGroup", "jobId", "triggerType"],
  filters: {
    tab: enumFilter(JOB_TABS),
    keyword: stringFilter,
    jobGroup: stringFilter,
    status: enumFilter([...JOB_STATUS_VALUES, ...JOB_LOG_STATUS_VALUES] as const),
    handlerKey: stringFilter,
    logId: positiveIntFilter,
    jobId: positiveIntFilter,
    triggerType: enumFilter(JOB_TRIGGER_TYPE_VALUES),
    startedFrom: isoDateFilter,
    startedTo: isoDateFilter,
    startedBefore: isoDateFilter,
  },
});

type JobConfirmAction =
  | { kind: "run"; job: ScheduledJobItem }
  | { kind: "delete"; job: ScheduledJobItem };

export const Route = createFileRoute("/_dashboard/monitor/jobs")({
  validateSearch: jobsTableSearch.validateSearch,
  beforeLoad: requirePermission(
    [PERMISSIONS.MONITOR_JOB_LIST, PERMISSIONS.MONITOR_JOB_LOG_LIST],
    "ANY",
  ),
  component: ScheduledJobsPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.scheduledJobs") }],
  }),
});

function ScheduledJobsPage() {
  const { session } = Route.useRouteContext();
  const impersonated = session.impersonatedBy !== null;
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canListJobs = useHasPermission(PERMISSIONS.MONITOR_JOB_LIST);
  const canUpdateJob = useHasPermission(PERMISSIONS.MONITOR_JOB_UPDATE) && !impersonated;
  const canDeleteJob = useHasPermission(PERMISSIONS.MONITOR_JOB_DELETE) && !impersonated;
  const canRunJob = useHasPermission(PERMISSIONS.MONITOR_JOB_RUN) && !impersonated;
  const canViewJobLogs = useHasPermission(PERMISSIONS.MONITOR_JOB_LOG_LIST);

  const activeTab: "jobs" | "logs" =
    rawSearch.tab === "logs" && canViewJobLogs ? "logs" : canListJobs ? "jobs" : "logs";

  const { search, tableState, updateSearch } = jobsTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );

  const jobStatus =
    search.status === SCHEDULED_JOB_STATUSES.ENABLED ||
    search.status === SCHEDULED_JOB_STATUSES.PAUSED
      ? search.status
      : undefined;
  const logStatus =
    search.status && (JOB_LOG_STATUS_VALUES as readonly string[]).includes(search.status)
      ? (search.status as (typeof JOB_LOG_STATUS_VALUES)[number])
      : undefined;

  useRegisterAgentPageContext({
    pageKey: activeTab === "logs" ? "monitor.job-logs" : "monitor.jobs",
    title: activeTab === "logs" ? t("jobLogs") : t("scheduledJobs"),
    filters: {
      tab: activeTab,
      keyword: rawSearch.keyword,
      jobGroup: rawSearch.jobGroup,
      status: rawSearch.status,
      handlerKey: rawSearch.handlerKey,
      jobId: rawSearch.jobId,
    },
  });

  const optionsQuery = $api.useQuery("get", "/api/monitor/jobs/options", undefined, {
    enabled: canListJobs && activeTab === "jobs",
  });
  const handlersQuery = $api.useQuery("get", "/api/monitor/jobs/handlers", undefined, {
    enabled: canListJobs && activeTab === "jobs",
  });
  const jobsQuery = $api.useQuery(
    "get",
    "/api/monitor/jobs",
    {
      params: {
        query: {
          page: search.page,
          pageSize: search.pageSize,
          sortBy: search.sortBy,
          sortOrder: search.sortOrder,
          keyword: search.keyword,
          jobGroup: search.jobGroup,
          status: jobStatus,
          handlerKey: search.handlerKey,
        },
      },
    },
    { enabled: canListJobs && activeTab === "jobs" },
  );

  const jobs = jobsQuery.data?.items ?? EMPTY_JOBS;
  const handlers = handlersQuery.data?.items ?? EMPTY_HANDLERS;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<ScheduledJobItem | null>(null);
  const statusAction = useApiAction();
  const jobConfirm = useConfirmAction<JobConfirmAction>();

  const handlerFilterOptions = useMemo(
    () =>
      handlers.map((item) => ({
        label: item.name,
        value: item.handlerKey,
      })),
    [handlers],
  );

  const groupFilterOptions = useMemo(() => {
    const groups = new Set(optionsQuery.data?.items.map((job) => job.jobGroup));
    return Array.from(groups)
      .sort()
      .map((group) => ({ label: group, value: group }));
  }, [optionsQuery.data]);

  const handleToggleStatus = async (job: ScheduledJobItem) => {
    const nextStatus =
      job.status === SCHEDULED_JOB_STATUSES.ENABLED
        ? SCHEDULED_JOB_STATUSES.PAUSED
        : SCHEDULED_JOB_STATUSES.ENABLED;
    await statusAction.run(
      (api) =>
        api.PATCH("/api/monitor/jobs/{id}/status", {
          params: { path: { id: job.id } },
          body: { status: nextStatus },
        }),
      {
        fallbackError: t("jobStatusChangeFailed"),
        successMessage:
          nextStatus === SCHEDULED_JOB_STATUSES.ENABLED
            ? t("scheduledJobResumed", { name: job.name })
            : t("scheduledJobPaused", { name: job.name }),
        invalidateKeys: INVALIDATE_SCOPES.jobs,
      },
    );
  };

  const columns: DataTableColumnDefList<ScheduledJobItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("jobName")} />,
      meta: { label: t("jobName") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          {row.original.remark ? (
            <div
              className="max-w-xs truncate text-[11px] text-muted-foreground"
              title={row.original.remark}
            >
              {row.original.remark}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "jobGroup",
      header: t("group"),
      enableSorting: false,
      meta: { label: t("group") },
      cell: ({ row }) => <DictBadge variant="secondary">{row.original.jobGroup}</DictBadge>,
    },
    {
      accessorKey: "handlerKey",
      header: t("registeredHandler"),
      enableSorting: false,
      meta: { label: t("registeredHandler") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="text-xs font-medium">
            {row.original.handlerName ?? t("unregisteredHandler")}
          </div>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {row.original.handlerKey}
          </code>
        </div>
      ),
    },
    {
      accessorKey: "payload",
      header: t("payload"),
      enableSorting: false,
      meta: { label: t("payload") },
      cell: ({ row }) => {
        if (!row.original.payload || Object.keys(row.original.payload).length === 0) {
          return <span className="text-xs text-muted-foreground">—</span>;
        }
        const compact = JSON.stringify(row.original.payload);
        return (
          <code
            className="block max-w-44 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            title={JSON.stringify(row.original.payload, null, 2)}
          >
            {compact}
          </code>
        );
      },
    },
    {
      accessorKey: "cronExpression",
      header: t("cronAndNextRun"),
      enableSorting: false,
      meta: { label: t("cronExpression") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
            {row.original.cronExpression}
          </code>
          <div className="text-[11px] text-muted-foreground">
            {row.original.nextRunAt
              ? t("nextJobRun", { time: formatDateTime(row.original.nextRunAt) })
              : t("schedulePaused")}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: t("scheduleStatus"),
      enableSorting: false,
      meta: { label: t("scheduleStatus") },
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.status === SCHEDULED_JOB_STATUSES.ENABLED ? "success" : "warning"}
        >
          {row.original.status === SCHEDULED_JOB_STATUSES.ENABLED ? t("enabled") : t("paused")}
        </DictBadge>
      ),
    },
    {
      accessorKey: "retryAttempts",
      header: t("retriesTimeout"),
      enableSorting: false,
      meta: { label: t("retriesTimeout") },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{t("jobRetryCount", { count: row.original.retryAttempts })}</div>
          <div className="text-[11px]">
            {row.original.timeoutMs
              ? formatNumber(row.original.timeoutMs, { style: "unit", unit: "millisecond" })
              : t("noTimeoutByDefault")}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title={t("lastUpdated")} />,
      meta: { label: t("lastUpdated") },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.updatedAt)}</div>
          {row.original.createdByName ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span>{t("jobCreatedBy", { name: row.original.createdByName })}</span>
              {row.original.createdByArchived ? (
                <DictBadge variant="secondary">{t("archivedUser")}</DictBadge>
              ) : null}
            </div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<ScheduledJobItem>({
      rowLabel: ({ original }) => `${original.name} (#${original.id})`,
      header: t("actions"),
      maxInline: 2,
      actions: [
        {
          id: "run-now",
          label: t("runNow"),
          hidden: !canRunJob,
          disabled: jobConfirm.pending,
          onSelect: (targetRow) => jobConfirm.request({ kind: "run", job: targetRow.original }),
        },
        {
          id: "pause",
          label: t("pause"),
          hidden: (targetRow) =>
            !canUpdateJob || targetRow.original.status !== SCHEDULED_JOB_STATUSES.ENABLED,
          disabled: statusAction.pending,
          onSelect: (targetRow) => {
            void handleToggleStatus(targetRow.original);
          },
        },
        {
          id: "resume",
          label: t("resume"),
          hidden: (targetRow) =>
            !canUpdateJob || targetRow.original.status !== SCHEDULED_JOB_STATUSES.PAUSED,
          disabled: statusAction.pending,
          onSelect: (targetRow) => {
            void handleToggleStatus(targetRow.original);
          },
        },
        {
          id: "logs",
          label: t("viewLogs"),
          menuIcon: rowActionIcons.viewLogs,
          hidden: !canViewJobLogs,
          onSelect: (targetRow) => {
            updateSearch({
              tab: "logs",
              jobId: targetRow.original.id,
              page: 1,
              keyword: undefined,
              status: undefined,
              jobGroup: undefined,
              handlerKey: undefined,
            });
          },
        },
        {
          id: "edit",
          label: t("edit"),
          menuIcon: rowActionIcons.edit,
          hidden: !canUpdateJob,
          onSelect: (targetRow) => {
            setEditingJob(targetRow.original);
            setDialogOpen(true);
          },
        },
        { type: "separator" },
        {
          id: "delete",
          label: t("delete"),
          menuIcon: rowActionIcons.delete,
          hidden: !canDeleteJob,
          destructive: true,
          onSelect: (targetRow) => jobConfirm.request({ kind: "delete", job: targetRow.original }),
        },
      ],
    }),
  ];

  const jobsTable = (
    <ServerDataTable
      columns={columns}
      data={jobs}
      errorMessage={t("scheduledJobsLoadFailed")}
      filters={
        <>
          <DataTableFacetedFilter
            columnId="status"
            options={[
              { label: t("enabled"), value: SCHEDULED_JOB_STATUSES.ENABLED },
              { label: t("paused"), value: SCHEDULED_JOB_STATUSES.PAUSED },
            ]}
            selectionMode="single"
            showCounts={false}
            title={t("scheduleStatus")}
          />
          {handlerFilterOptions.length > 0 ? (
            <DataTableFacetedFilter
              columnId="handlerKey"
              options={handlerFilterOptions}
              selectionMode="single"
              showCounts={false}
              title={t("handler")}
            />
          ) : null}
          <DataTableFacetedFilter
            columnId="jobGroup"
            disabled={optionsQuery.isPending}
            options={groupFilterOptions}
            selectionMode="single"
            showCounts={false}
            title={t("group")}
          />
        </>
      }
      getRowId={(row) => String(row.id)}
      isError={jobsQuery.isError}
      loading={jobsQuery.isPending}
      onRetry={() => void jobsQuery.refetch()}
      preferenceKey="/monitor/jobs#jobs"
      searchAriaLabel={t("searchScheduledJobs")}
      searchPlaceholder={t("scheduledJobsSearchPlaceholder")}
      tableState={tableState}
      total={jobsQuery.data?.total}
    />
  );

  const logsPanel = (
    <JobLogsPanel
      onUpdateSearch={(patch) => updateSearch(patch)}
      search={{
        page: search.page,
        pageSize: search.pageSize,
        keyword: search.keyword,
        logId: search.logId,
        jobId: search.jobId,
        handlerKey: search.handlerKey,
        status: logStatus,
        triggerType: search.triggerType,
        startedFrom: search.startedFrom,
        startedTo: search.startedTo,
        startedBefore: search.startedBefore,
      }}
      tableState={tableState}
    />
  );

  const handleTabChange = (next: string | null) => {
    if (next !== "jobs" && next !== "logs") return;
    updateSearch({
      tab: next === "jobs" ? undefined : "logs",
      page: 1,
      keyword: undefined,
      status: undefined,
      jobGroup: undefined,
      handlerKey: undefined,
      jobId: undefined,
      logId: undefined,
      triggerType: undefined,
      startedFrom: undefined,
      startedTo: undefined,
      startedBefore: undefined,
    });
  };

  return (
    <AdminPage
      actions={
        <>
          {activeTab === "logs" && search.jobId !== undefined ? (
            <Button
              onClick={() => updateSearch({ jobId: undefined, page: 1 })}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("clearJobFilter", { id: search.jobId })}
            </Button>
          ) : null}
          {activeTab === "jobs" ? (
            <RefreshButton
              onRefresh={() => jobsQuery.refetch()}
              refreshing={jobsQuery.isFetching}
            />
          ) : null}
          {!impersonated && activeTab === "jobs" ? (
            <Can permission={PERMISSIONS.MONITOR_JOB_CREATE}>
              <Button
                onClick={() => {
                  setEditingJob(null);
                  setDialogOpen(true);
                }}
                size="sm"
                type="button"
              >
                {t("addScheduledJob")}
              </Button>
            </Can>
          ) : null}
        </>
      }
      description={activeTab === "logs" ? t("jobLogsDescription") : t("scheduledJobsDescription")}
      title={t("scheduledJobs")}
    >
      {canListJobs && canViewJobLogs ? (
        <Tabs className="gap-4" onValueChange={handleTabChange} value={activeTab}>
          <TabsList className="border-b" variant="line">
            <TabsTrigger value="jobs">{t("jobsTabList")}</TabsTrigger>
            <TabsTrigger value="logs">{t("jobLogs")}</TabsTrigger>
          </TabsList>
          <TabsContent value="jobs">{jobsTable}</TabsContent>
          <TabsContent value="logs">{logsPanel}</TabsContent>
        </Tabs>
      ) : activeTab === "jobs" ? (
        jobsTable
      ) : (
        logsPanel
      )}

      {canListJobs ? (
        <>
          <JobFormDialog
            editing={editingJob}
            handlers={handlers}
            onOpenChange={setDialogOpen}
            open={dialogOpen}
          />

          <ConfirmActionDialog
            confirmText={(action) => (action.kind === "run" ? t("runNow") : t("confirmDeletion"))}
            controller={jobConfirm}
            description={(action) =>
              action.kind === "run"
                ? t("confirmRunScheduledJob", {
                    name: action.job.name,
                    handler: action.job.handlerKey,
                  })
                : t("confirmDeleteScheduledJob", { name: action.job.name })
            }
            onConfirm={(action, run) => {
              if (action.kind === "run") {
                return run(
                  (api) =>
                    api.POST("/api/monitor/jobs/{id}/run", {
                      params: { path: { id: action.job.id } },
                    }),
                  {
                    fallbackError: t("scheduledJobRunFailed"),
                    successMessage: t("scheduledJobQueued", { name: action.job.name }),
                    invalidateKeys: INVALIDATE_SCOPES.jobLogs,
                  },
                );
              }

              return run(
                (api) =>
                  api.DELETE("/api/monitor/jobs/{id}", {
                    params: { path: { id: action.job.id } },
                  }),
                {
                  fallbackError: t("scheduledJobDeleteFailed"),
                  successMessage: t("scheduledJobDeleted", { name: action.job.name }),
                  invalidateKeys: INVALIDATE_SCOPES.jobs,
                },
              );
            }}
            title={(action) =>
              action.kind === "run" ? t("runScheduledJobNow") : t("deleteScheduledJob")
            }
            variant={(action) => (action.kind === "delete" ? "destructive" : "default")}
          />
        </>
      ) : null}
    </AdminPage>
  );
}
