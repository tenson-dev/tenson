import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import {
  DICT_CODES,
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPES,
  JOB_TRIGGER_TYPE_VALUES,
  type JobTriggerType,
  PERMISSIONS,
} from "@tenson/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { buttonVariants, Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { toast } from "@tenson/ui/components/toast";
import { useTranslations } from "use-intl";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { RefreshButton } from "../../../components/refresh-button";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useAdminDateTime } from "../../../lib/date";
import { useAdminFormat } from "../../../lib/format";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

type JobLogItem = ApiComponents["schemas"]["JobLogItem"];

const jobLogsTableSearch = defineTableSearch({
  sortBy: [] as const,
  columnFilters: ["jobId", "status", "triggerType"],
  filters: {
    keyword: stringFilter,
    logId: positiveIntFilter,
    jobId: positiveIntFilter,
    handlerKey: stringFilter,
    status: enumFilter(JOB_LOG_STATUS_VALUES),
    triggerType: enumFilter(JOB_TRIGGER_TYPE_VALUES),
    startedFrom: isoDateFilter,
    startedTo: isoDateFilter,
    startedBefore: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/monitor/job-logs")({
  validateSearch: jobLogsTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_JOB_LOG_LIST),
  component: JobLogsPage,
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.jobLogs") }],
  }),
});

function JobLogsPage() {
  const t = useTranslations("operations");
  const triggerTypeLabels: Record<JobTriggerType, string> = {
    [JOB_TRIGGER_TYPES.SCHEDULED]: t("scheduled"),
    [JOB_TRIGGER_TYPES.MANUAL]: t("manual"),
  };
  const triggerTypeOptions = JOB_TRIGGER_TYPE_VALUES.map((value) => ({
    value,
    label: triggerTypeLabels[value],
  }));
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const formatDurationMs = (durationMs: number | null) => {
    if (durationMs === null) return t("running");
    if (durationMs < 1_000) {
      return formatNumber(durationMs, { style: "unit", unit: "millisecond" });
    }
    return formatNumber(durationMs / 1_000, {
      style: "unit",
      unit: "second",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canListJobs = useHasPermission(PERMISSIONS.MONITOR_JOB_LIST);
  const {
    search,
    query: { logId, ...query },
    tableState,
    updateSearch,
  } = jobLogsTableSearch.createControls(rawSearch, (update, replace) => {
    void navigate({ search: update, replace });
  });

  const canViewRuns = useHasPermission(PERMISSIONS.AGENT_RUN_LIST);

  const jobsDirectoryQuery = $api.useQuery("get", "/api/monitor/jobs/options", undefined, {
    enabled: canListJobs,
  });

  const jobFilterOptions: DataTableFacetedFilterOption[] = (
    jobsDirectoryQuery.data?.items ?? []
  ).map((job) => ({
    value: String(job.id),
    label: job.name,
    group: job.jobGroup,
  }));
  if (
    search.jobId !== undefined &&
    !jobFilterOptions.some((option) => option.value === String(search.jobId))
  ) {
    jobFilterOptions.push({ value: String(search.jobId), label: t("jobId", { id: search.jobId }) });
  }

  const logsQuery = $api.useQuery("get", "/api/monitor/job-logs", {
    params: { query },
  });

  const detailQuery = $api.useQuery(
    "get",
    "/api/monitor/job-logs/{id}",
    {
      params: { path: { id: logId ?? 1 } },
    },
    {
      enabled: logId !== undefined,
    },
  );

  const detail = detailQuery.data;

  const handleCopyStack = async (stack: string) => {
    try {
      await navigator.clipboard.writeText(stack);
      toast.success(t("errorStackCopiedToClipboard"));
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  const columns: DataTableColumnDefList<JobLogItem> = [
    {
      id: "jobId",
      accessorKey: "jobName",
      header: t("scheduledJobs"),
      enableSorting: false,
      meta: { label: t("scheduledJobs") },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">
              {row.original.jobName ?? t("jobId", { id: row.original.jobId })}
            </span>
            {row.original.jobGroup ? (
              <DictBadge variant="secondary">{row.original.jobGroup}</DictBadge>
            ) : null}
          </div>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {row.original.handlerKey}
          </code>
        </div>
      ),
    },
    {
      accessorKey: "triggerType",
      header: t("trigger"),
      enableSorting: false,
      meta: { label: t("trigger") },
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.triggerType === JOB_TRIGGER_TYPES.MANUAL ? "info" : "secondary"}
        >
          {triggerTypeLabels[row.original.triggerType]}
        </DictBadge>
      ),
    },
    {
      accessorKey: "status",
      header: t("runStatus"),
      enableSorting: false,
      meta: { label: t("runStatus") },
      cell: ({ row }) => <DictTag code={DICT_CODES.JOB_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "startedAt",
      header: t("startedAt"),
      enableSorting: false,
      meta: { label: t("startedAt") },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.startedAt)}</div>
          {row.original.finishedAt ? (
            <div className="text-[11px]">
              {t("jobFinishedAt", { time: formatDateTime(row.original.finishedAt) })}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "durationMs",
      header: t("duration"),
      enableSorting: false,
      meta: { label: t("duration") },
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDurationMs(row.original.durationMs)}
        </span>
      ),
    },
    {
      accessorKey: "resultSummary",
      header: t("runSummary"),
      enableSorting: false,
      meta: { label: t("runSummary") },
      cell: ({ row }) => (
        <div
          className="max-w-xs truncate text-xs text-muted-foreground"
          title={row.original.resultSummary ?? undefined}
        >
          {row.original.resultSummary ?? "—"}
        </div>
      ),
    },
    createActionsColumn<JobLogItem>({
      header: t("actions"),
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: t("viewDetails"),
          onSelect: (targetRow) => {
            updateSearch({ logId: targetRow.original.id });
          },
        },
      ],
    }),
  ];

  return (
    <AdminPage
      actions={
        <>
          {search.jobId !== undefined ? (
            <Button
              onClick={() => updateSearch({ jobId: undefined, page: 1 })}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("clearJobFilter", { id: search.jobId })}
            </Button>
          ) : null}
          <RefreshButton onRefresh={() => logsQuery.refetch()} refreshing={logsQuery.isFetching} />
        </>
      }
      description={t("jobLogsDescription")}
      title={t("jobLogs")}
    >
      <ServerDataTable
        columns={columns}
        data={logsQuery.data?.items}
        enableSorting={false}
        errorMessage={t("jobLogsLoadFailed")}
        filters={
          <>
            {canListJobs ? (
              <DataTableFacetedFilter
                columnId="jobId"
                disabled={jobsDirectoryQuery.isPending && jobFilterOptions.length === 0}
                options={jobFilterOptions}
                selectionMode="single"
                showCounts={false}
                title={t("scheduledJobs")}
              />
            ) : null}
            <DataTableDictionaryFilter
              code={DICT_CODES.JOB_STATUS}
              columnId="status"
              title={t("runStatus")}
            />
            <DataTableFacetedFilter
              columnId="triggerType"
              options={triggerTypeOptions}
              selectionMode="single"
              showCounts={false}
              title={t("trigger")}
            />
            <LogDateRangeFilter
              endAt={search.startedTo}
              endBefore={search.startedBefore}
              onChange={(patch) => {
                updateSearch({
                  page: 1,
                  startedFrom: patch.startAt,
                  startedTo: patch.endAt,
                  startedBefore: patch.endBefore,
                });
              }}
              startAt={search.startedFrom}
            />
          </>
        }
        getRowId={(row) => String(row.id)}
        isError={logsQuery.isError}
        loading={logsQuery.isPending}
        onRetry={() => void logsQuery.refetch()}
        searchAriaLabel={t("jobLogsSearchLabel")}
        searchPlaceholder={t("jobLogsSearchPlaceholder")}
        tableState={tableState}
        total={logsQuery.data?.total}
      />

      <Sheet
        onOpenChange={(open) => {
          if (!open) updateSearch({ logId: undefined });
        }}
        open={logId !== undefined}
      >
        <SheetContent className="w-full sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>
              {t("jobLogDetails")}
              {detail ? ` #${detail.id}` : ""}
            </SheetTitle>
            <SheetDescription>{t("jobLogDetailDescription")}</SheetDescription>
          </SheetHeader>

          <SheetBody className="space-y-6">
            {detailQuery.isPending ? (
              <p className="text-xs text-muted-foreground">{t("loadingDetails")}</p>
            ) : detailQuery.isError ? (
              <QueryErrorAlert
                message={t("jobLogDetailLoadFailed")}
                onRetry={() => void detailQuery.refetch()}
              />
            ) : detail ? (
              <>
                <div className="grid gap-x-6 gap-y-4 rounded-xl border bg-muted/20 p-4 text-sm sm:grid-cols-2 [&>div]:flex [&>div]:min-w-0 [&>div]:flex-col [&>div]:items-start [&>div]:gap-1 [&>div>:first-child]:text-xs [&>div>:first-child]:font-normal">
                  <div>
                    <span className="text-muted-foreground">{t("jobLogJob")}</span>
                    <span className="font-medium">
                      {detail.jobName ?? t("jobId", { id: detail.jobId })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogHandler")}</span>
                    <code className="font-mono break-all">{detail.handlerKey}</code>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogStatus")}</span>
                    <DictTag code={DICT_CODES.JOB_STATUS} value={detail.status} />
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogTrigger")}</span>
                    <span>{triggerTypeLabels[detail.triggerType]}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogStartedAt")}</span>
                    <span className="font-mono break-words">
                      {formatDateTime(detail.startedAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogFinished")}</span>
                    <span className="font-mono">
                      {t("jobFinishedAtWithDuration", {
                        time: detail.finishedAt ? formatDateTime(detail.finishedAt) : t("running"),
                        duration: formatDurationMs(detail.durationMs),
                      })}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-sm font-medium">{t("outputSummary")}</div>
                  <ScrollArea className="max-h-48 rounded-lg border bg-muted/40">
                    <pre className="p-3 font-mono text-xs break-all whitespace-pre-wrap">
                      {detail.resultSummary ?? t("noOutputSummary")}
                    </pre>
                  </ScrollArea>
                </div>

                {detail.errorStack ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-destructive">
                        {t("errorStackRedacted")}
                      </span>
                      <Button
                        onClick={() => void handleCopyStack(detail.errorStack ?? "")}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        {t("copyStack")}
                      </Button>
                    </div>
                    <ScrollArea className="max-h-96 rounded-lg border border-destructive/30 bg-destructive/5">
                      <pre className="p-3 font-mono text-xs break-all whitespace-pre-wrap text-destructive">
                        {detail.errorStack}
                      </pre>
                    </ScrollArea>
                  </div>
                ) : null}
              </>
            ) : null}
          </SheetBody>
          {detail?.runId && canViewRuns && (
            <SheetFooter className="flex-row justify-end">
              <Link
                className={buttonVariants({ variant: "outline", size: "sm" })}
                to="/agent/runs"
                search={{ runId: detail.runId }}
              >
                {t("agentJob.runLink")}
              </Link>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>
    </AdminPage>
  );
}
