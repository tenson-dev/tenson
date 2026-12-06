import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import {
  DICT_CODES,
  JOB_LOG_STATUS_VALUES,
  JOB_TRIGGER_TYPES,
  JOB_TRIGGER_TYPE_VALUES,
  type JobTriggerType,
  PERMISSIONS,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import {
  createActionsColumn,
  DataTable,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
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
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { DataTableDictionaryFilter } from "../../../components/data-table-dictionary-filter";
import { DictTag } from "../../../components/dict-tag";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { $api } from "../../../lib/api";
import { evaluatePermissionGuard, useHasPermission } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

type JobLogItem = ApiComponents["schemas"]["JobLogItem"];
const EMPTY_JOB_LOGS: JobLogItem[] = [];
const ALL_JOBS_SENTINEL = "__all__";

const TRIGGER_TYPE_LABELS: Record<JobTriggerType, string> = {
  [JOB_TRIGGER_TYPES.SCHEDULED]: "定时调度",
  [JOB_TRIGGER_TYPES.MANUAL]: "手动触发",
};

const TRIGGER_TYPE_OPTIONS = JOB_TRIGGER_TYPE_VALUES.map((value) => ({
  label: TRIGGER_TYPE_LABELS[value],
  value,
}));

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
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.MONITOR_JOB_LOG_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: JobLogsPage,
});

function formatDurationMs(durationMs: number | null): string {
  if (durationMs === null) return "执行中";
  if (durationMs < 1_000) return `${durationMs} ms`;
  return `${(durationMs / 1_000).toFixed(2)} s`;
}

function JobLogsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canListJobs = useHasPermission(PERMISSIONS.MONITOR_JOB_LIST);
  const { search, tableState, updateSearch } = jobLogsTableSearch.createControls(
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
      { value: ALL_JOBS_SENTINEL, label: "全部定时任务" },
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
        label: `任务 #${search.jobId}`,
      });
    }
    return options;
  }, [jobsDirectoryQuery.data?.items, search.jobId]);

  const logsQuery = $api.useQuery("get", "/api/monitor/job-logs", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.jobId !== undefined ? { jobId: search.jobId } : {}),
        ...(search.handlerKey ? { handlerKey: search.handlerKey } : {}),
        ...(search.status ? { status: search.status } : {}),
        ...(search.triggerType ? { triggerType: search.triggerType } : {}),
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.startedFrom ? { startedFrom: search.startedFrom } : {}),
        ...(search.startedTo ? { startedTo: search.startedTo } : {}),
      },
    },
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

  const logs = logsQuery.data?.items ?? EMPTY_JOB_LOGS;
  const detail = detailQuery.data;

  const handleCopyStack = async (stack: string) => {
    try {
      await navigator.clipboard.writeText(stack);
      toast.success("已复制错误堆栈至剪贴板");
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  };

  const columns: DataTableColumnDefList<JobLogItem> = [
    {
      accessorKey: "jobName",
      header: "定时任务",
      enableSorting: false,
      meta: { label: "定时任务" },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <span className="font-medium">
              {row.original.jobName ?? `任务 #${row.original.jobId}`}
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
      header: "触发方式",
      enableSorting: false,
      meta: { label: "触发方式" },
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.triggerType === JOB_TRIGGER_TYPES.MANUAL ? "info" : "secondary"}
        >
          {TRIGGER_TYPE_LABELS[row.original.triggerType]}
        </DictBadge>
      ),
    },
    {
      accessorKey: "status",
      header: "执行状态",
      enableSorting: false,
      meta: { label: "执行状态" },
      cell: ({ row }) => <DictTag code={DICT_CODES.JOB_STATUS} value={row.original.status} />,
    },
    {
      accessorKey: "startedAt",
      header: "开始时间",
      enableSorting: false,
      meta: { label: "开始时间" },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.startedAt)}</div>
          {row.original.finishedAt ? (
            <div className="text-[11px]">结束：{formatDateTime(row.original.finishedAt)}</div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "durationMs",
      header: "耗时",
      enableSorting: false,
      meta: { label: "耗时" },
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatDurationMs(row.original.durationMs)}
        </span>
      ),
    },
    {
      accessorKey: "resultSummary",
      header: "执行摘要",
      enableSorting: false,
      meta: { label: "执行摘要" },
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
      header: "操作",
      maxInline: 1,
      actions: [
        {
          id: "detail",
          label: "查看详情",
          onSelect: (targetRow) => {
            setDetailLogId(targetRow.original.id);
            setSheetOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">任务日志</h1>
          <p className="text-xs text-muted-foreground">
            记录全部定时调度与手工触发的执行耗时、输出摘要与脱敏错误堆栈，便于快速定位失败原因。
          </p>
        </div>

        <div className="flex items-center gap-2">
          {search.jobId !== undefined ? (
            <Button
              onClick={() => updateSearch({ jobId: undefined, page: 1 })}
              size="sm"
              type="button"
              variant="outline"
            >
              清除任务 #{search.jobId} 筛选
            </Button>
          ) : null}
          <Button
            onClick={() => void logsQuery.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            刷新日志
          </Button>
        </div>
      </div>

      {logsQuery.isError ? (
        <QueryErrorAlert
          message="加载任务执行日志失败，请稍后重试。"
          onRetry={() => void logsQuery.refetch()}
        />
      ) : null}

      <DataTable
        columns={columns}
        data={logs}
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={logsQuery.isPending}
        manualFiltering
        manualPagination
        rowCount={logsQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch
              aria-label="搜索任务名称、处理器或执行摘要"
              placeholder="搜索任务名称、处理器或执行摘要…"
            />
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
                  aria-label="按定时任务筛选"
                  className="w-48 border-input bg-background text-xs"
                  size="sm"
                >
                  <SelectValue placeholder="全部定时任务" />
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
              title="执行状态"
            />
            <DataTableFacetedFilter
              columnId="triggerType"
              options={TRIGGER_TYPE_OPTIONS}
              selectionMode="single"
              showCounts={false}
              title="触发方式"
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
          </div>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>

      <Sheet onOpenChange={setSheetOpen} open={sheetOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>执行日志详情{detail ? ` #${detail.id}` : ""}</SheetTitle>
            <SheetDescription>
              查看该次执行的状态、耗时、输出摘要及脱敏后的完整错误堆栈。
            </SheetDescription>
          </SheetHeader>

          <div className="mt-4 space-y-4 px-1">
            {detailQuery.isPending ? (
              <p className="text-xs text-muted-foreground">正在加载执行详情...</p>
            ) : detailQuery.isError ? (
              <QueryErrorAlert
                message="加载日志详情失败，请重试。"
                onRetry={() => void detailQuery.refetch()}
              />
            ) : detail ? (
              <>
                <div className="grid gap-3 rounded-xl border bg-muted/20 p-4 text-xs sm:grid-cols-2">
                  <div>
                    <span className="text-muted-foreground">所属任务：</span>
                    <span className="font-medium">{detail.jobName ?? `任务 #${detail.jobId}`}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">处理器：</span>
                    <code className="font-mono">{detail.handlerKey}</code>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">执行状态：</span>
                    <DictTag code={DICT_CODES.JOB_STATUS} value={detail.status} />
                  </div>
                  <div>
                    <span className="text-muted-foreground">触发方式：</span>
                    <span>{TRIGGER_TYPE_LABELS[detail.triggerType]}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">开始时间：</span>
                    <span className="font-mono">{formatDateTime(detail.startedAt)}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">结束时间 / 耗时：</span>
                    <span className="font-mono">
                      {detail.finishedAt ? formatDateTime(detail.finishedAt) : "执行中"}（
                      {formatDurationMs(detail.durationMs)}）
                    </span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-medium">输出摘要</div>
                  <pre className="max-h-48 overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap">
                    {detail.resultSummary ?? "（无输出摘要）"}
                  </pre>
                </div>

                {detail.errorStack ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-destructive">
                        错误堆栈（已脱敏）
                      </span>
                      <Button
                        onClick={() => void handleCopyStack(detail.errorStack ?? "")}
                        size="xs"
                        type="button"
                        variant="outline"
                      >
                        复制堆栈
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
    </div>
  );
}
