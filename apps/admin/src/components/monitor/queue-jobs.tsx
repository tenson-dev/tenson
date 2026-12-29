import {
  Alert02Icon,
  ArrowLeft01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  CodeIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ApiComponents } from "@tenson/api-client";
import { MAX_QUEUE_RETRY_BATCH, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  createDataTableLabels,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
  DataTableSearch,
  useDataTable,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { ScrollArea } from "@tenson/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { type ReactNode, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useHasPermission } from "../../lib/auth/authz";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../lib/i18n/date";
import { useAdminFormat } from "../../lib/i18n/format";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../lib/table/table-search";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { RefreshButton } from "../feedback/refresh-button";
import { LogDateRangeFilter } from "../logs/log-date-range-filter";
import {
  AdminPage,
  ServerDataTable,
  type ServerTableSelectionHandle,
} from "../table/server-data-table";

type Queue = ApiComponents["schemas"]["QueueOverview"];
type Job = ApiComponents["schemas"]["QueueJob"];
type Result = ApiComponents["schemas"]["QueueRetryResult"];
type RetryTarget =
  | { jobId: string }
  | {
      body: ApiComponents["schemas"]["RetryQueueJobs"];
      count: number;
      clearSelection?: () => void;
    };

const jobLabel = (job: Job) => `${job.jobName} (${job.jobId})`;

const statuses = [
  "failed",
  "waiting",
  "active",
  "delayed",
] as const satisfies readonly Job["status"][];

const statusVariant: Record<Job["status"], "destructive" | "warning" | "info" | "secondary"> = {
  failed: "destructive",
  waiting: "warning",
  active: "info",
  delayed: "secondary",
};

export const queueSearch = defineTableSearch({
  sortBy: [],
  columnFilters: ["status", "jobName", "errorKeyword"],
  filters: {
    queue: stringFilter,
    status: enumFilter(statuses),
    jobName: stringFilter,
    errorKeyword: stringFilter,
    createdFrom: isoDateFilter,
    createdBefore: isoDateFilter,
  },
});

function RetryMatching({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useTranslations("queues");
  const { table } = useDataTable<Job>();
  return (
    <table.Subscribe source={table.atoms.rowSelection}>
      {() =>
        table.getSelectedRowIds().length ? null : (
          <Button size="sm" variant="outline" disabled={disabled} onClick={onClick}>
            {t("retryMatching")}
          </Button>
        )
      }
    </table.Subscribe>
  );
}

export function QueueJobs({
  queue,
  controls,
  onBack,
  notice,
  relatedConsole,
}: {
  queue: Queue;
  controls: ReturnType<typeof queueSearch.createControls>;
  onBack: () => void;
  notice: ReactNode;
  relatedConsole?: ReactNode;
}) {
  const t = useTranslations("queues");
  const { rowAction } = createDataTableLabels(useLocale());
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const { search, tableState, updateSearch } = controls;
  const { page, pageSize, jobName, errorKeyword, createdFrom, createdBefore, status } = search;
  const showFailureControls = status === undefined || status === "failed";
  const filters = {
    jobName,
    errorKeyword: showFailureControls ? errorKeyword : undefined,
    createdFrom,
    // The picker returns the next local midnight. BullMQ timestamps have millisecond precision.
    createdTo: createdBefore ? new Date(Date.parse(createdBefore) - 1).toISOString() : undefined,
  };
  const path = { queueName: queue.name };
  const jobs = $api.useQuery("get", "/api/monitor/queues/{queueName}/jobs", {
    params: { path, query: { status, page, pageSize, ...filters } },
  });
  const canOperateQueue =
    useHasPermission(PERMISSIONS.MONITOR_QUEUE_OPERATE) && queue.allowRetryFailed;
  const canRetry = canOperateQueue && showFailureControls;
  const canRetryMatching = canOperateQueue && status === "failed";
  const confirm = useConfirmAction<RetryTarget>();
  const selection = useRef<ServerTableSelectionHandle>(null);
  const [resultState, setResultState] = useState<{
    status: Job["status"] | undefined;
    data: Result;
  }>();
  const result = resultState && resultState.status === status ? resultState.data : undefined;
  const [inspectingJob, setInspectingJob] = useState<Job | null>(null);
  const statusOptions = statuses.map((value) => ({ value, label: t(value) }));
  const columns: DataTableColumnDefList<Job> = [
    {
      id: "jobName",
      accessorKey: "jobName",
      header: t("job"),
      size: 220,
      cell: ({ row: { original } }) => (
        <div className="grid gap-1 [overflow-wrap:anywhere] whitespace-normal">
          <span className="font-medium">{original.jobName}</span>
          <code className="text-xs text-muted-foreground">{original.jobId}</code>
        </div>
      ),
    },
    {
      id: "status",
      accessorKey: "status",
      header: t("status"),
      size: 100,
      cell: ({ row }) => (
        <DictBadge variant={statusVariant[row.original.status]}>{t(row.original.status)}</DictBadge>
      ),
    },
    {
      accessorKey: "createdAt",
      header: t("created"),
      size: 178,
      cell: ({ row }) => formatDateTime(row.original.createdAt),
    },
    {
      accessorKey: "attemptsMade",
      header: t("attempts"),
      size: 92,
      cell: ({ row }) => formatNumber(row.original.attemptsMade),
    },
    {
      accessorKey: "safeSummary",
      header: t("summary"),
      size: 200,
      cell: ({ row }) => (
        <dl className="grid gap-1 text-xs [overflow-wrap:anywhere] whitespace-normal">
          {Object.entries(row.original.safeSummary).map(([key, value]) => (
            <div key={key} className="flex flex-wrap gap-x-2">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="font-mono">{value}</dd>
            </div>
          ))}
        </dl>
      ),
    },
    ...(showFailureControls
      ? [
          {
            id: "errorKeyword",
            accessorKey: "failedReason",
            header: t("failure"),
            size: 320,
            cell: ({ row: { original } }: { row: { original: Job } }) => (
              <div className="space-y-1.5 text-xs [overflow-wrap:anywhere] whitespace-normal">
                {original.failedReason && (
                  <p className="line-clamp-3" title={original.failedReason}>
                    {original.failedReason}
                  </p>
                )}
                {original.stacktrace.length > 0 && (
                  <Button
                    aria-label={rowAction(t("stacktrace"), jobLabel(original))}
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="-ms-2 h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setInspectingJob(original)}
                  >
                    <HugeiconsIcon aria-hidden icon={CodeIcon} className="size-3.5" />
                    {t("stacktrace")}
                  </Button>
                )}
              </div>
            ),
          },
        ]
      : []),
    ...(canRetry
      ? [
          createActionsColumn<Job>({
            rowLabel: ({ original }) => jobLabel(original),
            header: t("actions"),
            maxInline: 1,
            actions: [
              {
                id: "retry",
                label: t("retry"),
                hidden: ({ original }) => original.status !== "failed",
                onSelect: ({ original }) => confirm.request({ jobId: original.jobId }),
              },
            ],
          }),
        ]
      : []),
  ];

  return (
    <AdminPage
      title={queue.name}
      description={!queue.allowRetryFailed ? t("managedHint") : undefined}
      actions={
        <>
          {relatedConsole}
          <Button size="sm" variant="outline" onClick={onBack}>
            <HugeiconsIcon aria-hidden icon={ArrowLeft01Icon} size={14} />
            {t("back")}
          </Button>
          <RefreshButton refreshing={jobs.isFetching} onRefresh={() => jobs.refetch()} />
        </>
      }
    >
      {notice}
      {result && (
        <output className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <HugeiconsIcon
            aria-hidden
            icon={result.failed > 0 || result.truncated ? Alert02Icon : CheckmarkCircle02Icon}
            className={
              result.failed > 0 || result.truncated
                ? "size-4 shrink-0 text-amber-600 dark:text-amber-400"
                : "size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            }
          />
          <span className="flex-1">
            {t("result", {
              retried: result.retried,
              skipped: result.skipped,
              failed: result.failed,
            })}
            {result.truncated && (
              <span className="ms-2">{t("limited", { limit: MAX_QUEUE_RETRY_BATCH })}</span>
            )}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t("dismiss")}
            onClick={() => setResultState(undefined)}
          >
            <HugeiconsIcon aria-hidden icon={Cancel01Icon} className="size-3.5" />
          </Button>
        </output>
      )}
      <ServerDataTable
        preferenceKey="monitor-queue-jobs"
        columns={columns}
        getRowId={(job) => job.jobId}
        data={jobs.data?.items}
        total={jobs.data?.total}
        loading={jobs.isFetching}
        isError={jobs.isError}
        errorMessage={t("jobsFailed")}
        onRetry={() => void jobs.refetch()}
        tableState={tableState}
        enableSorting={false}
        filters={
          <>
            <DataTableSearch
              columnId="jobName"
              aria-label={t("searchName")}
              placeholder={t("searchName")}
            />
            <DataTableFacetedFilter
              columnId="status"
              title={t("status")}
              options={statusOptions}
              selectionMode="single"
              showCounts={false}
            />
            {showFailureControls && (
              <DataTableSearch
                columnId="errorKeyword"
                aria-label={t("searchError")}
                placeholder={t("searchError")}
              />
            )}
            <LogDateRangeFilter
              startAt={createdFrom}
              endBefore={createdBefore}
              onChange={({ startAt, endBefore }) =>
                updateSearch({ createdFrom: startAt, createdBefore: endBefore, page: 1 })
              }
            />
          </>
        }
        toolbarActions={
          canRetryMatching ? (
            <RetryMatching
              disabled={jobs.isFetching || jobs.isError || !jobs.data?.total}
              onClick={() => confirm.request({ body: { filters }, count: jobs.data!.total })}
            />
          ) : undefined
        }
        selection={
          canRetry
            ? {
                ref: selection,
                canSelect: (job) => job.status === "failed",
                selectRowLabel: (job) => t("select", { id: job.jobId }),
                actions: ({ selectedRows, clearSelection }) => (
                  <>
                    {selectedRows.length > MAX_QUEUE_RETRY_BATCH && (
                      <span className="text-xs">
                        {t("selectionLimit", { limit: MAX_QUEUE_RETRY_BATCH })}
                      </span>
                    )}
                    <Button
                      size="sm"
                      disabled={selectedRows.length > MAX_QUEUE_RETRY_BATCH}
                      onClick={() =>
                        confirm.request({
                          body: { jobIds: selectedRows.map((job) => job.jobId) },
                          count: selectedRows.length,
                          clearSelection,
                        })
                      }
                    >
                      {t("retrySelected")}
                    </Button>
                  </>
                ),
              }
            : undefined
        }
      />
      <Sheet
        open={inspectingJob !== null}
        onOpenChange={(open) => {
          if (!open) setInspectingJob(null);
        }}
      >
        <SheetContent className="data-[side=right]:sm:max-w-2xl">
          {inspectingJob && (
            <>
              <SheetHeader>
                <SheetTitle>{t("stacktraceTitle", { id: inspectingJob.jobId })}</SheetTitle>
                <SheetDescription>{inspectingJob.jobName}</SheetDescription>
              </SheetHeader>
              <ScrollArea className="min-h-0 flex-1 px-4 pb-4">
                <div className="space-y-4">
                  {Object.keys(inspectingJob.safeSummary).length > 0 && (
                    <section className="space-y-1.5">
                      <h3 className="text-xs font-medium text-muted-foreground">{t("summary")}</h3>
                      <dl className="grid grid-cols-2 gap-2 rounded-lg border bg-muted/30 p-3 text-xs">
                        {Object.entries(inspectingJob.safeSummary).map(([key, value]) => (
                          <div key={key} className="space-y-0.5">
                            <dt className="text-muted-foreground">{key}</dt>
                            <dd className="font-mono break-all">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </section>
                  )}
                  {inspectingJob.failedReason && (
                    <section className="space-y-1.5">
                      <h3 className="text-xs font-medium text-muted-foreground">{t("failure")}</h3>
                      <p className="rounded-lg border bg-destructive/5 p-3 text-xs break-words text-foreground">
                        {inspectingJob.failedReason}
                      </p>
                    </section>
                  )}
                  <section className="space-y-1.5">
                    <h3 className="text-xs font-medium text-muted-foreground">{t("stacktrace")}</h3>
                    <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs leading-relaxed whitespace-pre">
                      {inspectingJob.stacktrace.join("\n")}
                    </pre>
                  </section>
                </div>
              </ScrollArea>
            </>
          )}
        </SheetContent>
      </Sheet>
      <ConfirmActionDialog
        controller={confirm}
        variant="default"
        title={t("retryTitle")}
        confirmText={t("confirmRetry")}
        description={(target) => {
          if ("jobId" in target) return t("singleHint", { id: target.jobId });
          if ("jobIds" in target.body) return t("selectedHint", { count: target.count });
          return t("matchingHint", { count: target.count, limit: MAX_QUEUE_RETRY_BATCH });
        }}
        onConfirm={(target, run) =>
          run<Result>(
            (api) =>
              "jobId" in target
                ? api.POST("/api/monitor/queues/{queueName}/jobs/{jobId}/retry", {
                    params: { path: { ...path, jobId: target.jobId } },
                  })
                : api.POST("/api/monitor/queues/{queueName}/jobs/retry-batch", {
                    params: { path },
                    body: target.body,
                  }),
            {
              fallbackError: t("operationFailed"),
              invalidateKeys: INVALIDATE_SCOPES.queues,
              onSuccess: (data) => {
                if (data) setResultState({ status, data });
                if ("jobId" in target) selection.current?.removeRow(target.jobId);
                else target.clearSelection?.();
              },
            },
          )
        }
      />
    </AdminPage>
  );
}
