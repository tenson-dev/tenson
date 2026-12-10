import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import {
  DICT_CODES,
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPES,
  JOB_TRIGGER_TYPE_VALUES,
  type JobTriggerType,
  PERMISSIONS,
} from "@workspace/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
} from "@workspace/ui/blocks/data-table";
import { DictBadge } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui/components/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { toast } from "@workspace/ui/components/toast";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { createAdminTranslator } from "../../../i18n/messages";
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
const ALL_JOBS_SENTINEL = "__all__";

const jobLogsTableSearch = defineTableSearch({
  sortBy: [] as const,
  columnFilters: ["status", "triggerType"],
  filters: {
    keyword: stringFilter,
    jobId: positiveIntFilter,
    handlerKey: stringFilter,
    status: enumFilter(JOB_LOG_STATUS_VALUES),
    triggerType: enumFilter(JOB_TRIGGER_TYPE_VALUES),
    startedFrom: isoDateFilter,
    startedTo: isoDateFilter,
  },
});

export const Route = createFileRoute("/_dashboard/monitor/job-logs")({
  validateSearch: jobLogsTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.MONITOR_JOB_LOG_LIST),
  component: JobLogsPage,
  head: ({ match }) => ({
    meta: [{ title: createAdminTranslator(match.context.regional)("operations.jobLogs") }],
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
  const { search, query, tableState, updateSearch } = jobLogsTableSearch.createControls(
    rawSearch,
    (update) => {
      void navigate({ search: update });
    },
  );

  const [detailLogId, setDetailLogId] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  const jobsDirectoryQuery = $api.useQuery(
    "get",
    "/api/monitor/jobs",
    {
      params: { query: { page: 1, pageSize: 100 } },
    },
    {
      enabled: canListJobs,
    },
  );

  const jobSelectItems = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: ALL_JOBS_SENTINEL, label: t("allScheduledJobs") },
    ];
    const seen = new Set<number>();
    for (const job of jobsDirectoryQuery.data?.items ?? []) {
      seen.add(job.id);
      options.push({
        value: String(job.id),
        label: `${job.name} (${job.jobGroup})`,
      });
    }
    if (search.jobId !== undefined && !seen.has(search.jobId)) {
      options.push({
        value: String(search.jobId),
        label: t("jobId", { id: search.jobId }),
      });
    }
    return options;
  }, [jobsDirectoryQuery.data?.items, search.jobId, t]);

  const logsQuery = $api.useQuery("get", "/api/monitor/job-logs", {
    params: { query },
  });

  const detailQuery = $api.useQuery(
    "get",
    "/api/monitor/job-logs/{id}",
    {
      params: { path: { id: detailLogId ?? 1 } },
    },
    {
      enabled: sheetOpen && detailLogId !== null,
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
            setDetailLogId(targetRow.original.id);
            setSheetOpen(true);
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
          <Button
            onClick={() => void logsQuery.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("refreshLogs")}
          </Button>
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
              <Select
                items={jobSelectItems}
                onValueChange={(next) => {
                  if (!next || next === ALL_JOBS_SENTINEL) {
                    updateSearch({ jobId: undefined, page: 1 });
                    return;
                  }
                  const parsed = Number.parseInt(next, 10);
                  if (Number.isInteger(parsed) && parsed > 0) {
                    updateSearch({ jobId: parsed, page: 1 });
                  }
                }}
                value={search.jobId !== undefined ? String(search.jobId) : ALL_JOBS_SENTINEL}
              >
                <SelectTrigger
                  aria-label={t("filterByScheduledJob")}
                  className="w-48 text-xs"
                  size="sm"
                >
                  <SelectValue placeholder={t("allScheduledJobs")} />
                </SelectTrigger>
                <SelectContent>
                  {jobSelectItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
              onChange={(patch) => {
                updateSearch({
                  page: 1,
                  startedFrom: patch.startAt,
                  startedTo: patch.endAt,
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

      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>
              {t("jobLogDetails")}
              {detail ? ` #${detail.id}` : ""}
            </SheetTitle>
            <SheetDescription>{t("jobLogDetailDescription")}</SheetDescription>
          </SheetHeader>

          <div className="mt-4 space-y-4 px-1">
            {detailQuery.isPending ? (
              <p className="text-xs text-muted-foreground">{t("loadingDetails")}</p>
            ) : detailQuery.isError ? (
              <QueryErrorAlert
                message={t("jobLogDetailLoadFailed")}
                onRetry={() => void detailQuery.refetch()}
              />
            ) : detail ? (
              <>
                <div className="grid gap-3 rounded-xl border bg-muted/20 p-4 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">{t("jobLogJob")}</span>
                    <span className="font-medium">
                      {detail.jobName ?? t("jobId", { id: detail.jobId })}
                    </span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogHandler")}</span>
                    <code className="font-mono">{detail.handlerKey}</code>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">{t("jobLogStatus")}</span>
                    <DictTag code={DICT_CODES.JOB_STATUS} value={detail.status} />
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogTrigger")}</span>
                    <span>{triggerTypeLabels[detail.triggerType]}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">{t("jobLogStartedAt")}</span>
                    <span className="font-mono">{formatDateTime(detail.startedAt)}</span>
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

                <div className="space-y-1.5">
                  <div className="text-xs font-medium">{t("outputSummary")}</div>
                  <pre className="max-h-48 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap">
                    {detail.resultSummary ?? t("noOutputSummary")}
                  </pre>
                </div>

                {detail.errorStack ? (
                  <div className="space-y-1.5">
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
                    <pre className="max-h-96 overflow-auto rounded-lg border border-destructive/30 bg-destructive/5 p-3 font-mono text-xs break-all whitespace-pre-wrap text-destructive">
                      {detail.errorStack}
                    </pre>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </AdminPage>
  );
}
