import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS, SCHEDULED_JOB_STATUSES } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { ConfirmDialog } from "@workspace/ui/components/confirm-dialog";
import {
  createActionsColumn,
  DataTable,
  DataTableColumnHeader,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableFacetedFilter,
  DataTablePagination,
  DataTableSearch,
  DataTableToolbar,
  DataTableViewOptions,
} from "@workspace/ui/components/data-table";
import { DictBadge } from "@workspace/ui/components/dict-badge";
import { useMemo, useState } from "react";

import { Can } from "../../../components/can";
import {
  type JobHandlerDescriptor,
  JobFormDialog,
  type ScheduledJobItem,
} from "../../../components/monitor/job-form-dialog";
import { QueueBoardLink } from "../../../components/monitor/queue-board-link";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { evaluatePermissionGuard, useHasPermission } from "../../../lib/authz";
import { formatDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import { defineTableSearch, enumFilter, stringFilter } from "../../../lib/table-search";

const EMPTY_JOBS: ScheduledJobItem[] = [];
const EMPTY_HANDLERS: JobHandlerDescriptor[] = [];

const jobsTableSearch = defineTableSearch({
  sortBy: ["updatedAt", "name", "createdAt", "id"] as const,
  columnFilters: ["status", "handlerKey", "jobGroup"],
  filters: {
    keyword: stringFilter,
    jobGroup: stringFilter,
    status: enumFilter([SCHEDULED_JOB_STATUSES.ENABLED, SCHEDULED_JOB_STATUSES.PAUSED] as const),
    handlerKey: stringFilter,
  },
});

export const Route = createFileRoute("/_dashboard/monitor/jobs")({
  validateSearch: jobsTableSearch.validateSearch,
  beforeLoad: ({ context }) => {
    const decision = evaluatePermissionGuard(context.authz, PERMISSIONS.MONITOR_JOB_LIST);
    if (!decision.allowed) {
      throw redirect({ to: decision.redirectTo });
    }
  },
  component: ScheduledJobsPage,
});

function ScheduledJobsPage() {
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canUpdateJob = useHasPermission(PERMISSIONS.MONITOR_JOB_UPDATE);
  const canDeleteJob = useHasPermission(PERMISSIONS.MONITOR_JOB_DELETE);
  const canRunJob = useHasPermission(PERMISSIONS.MONITOR_JOB_RUN);
  const canViewJobLogs = useHasPermission(PERMISSIONS.MONITOR_JOB_LOG_LIST);

  const { search, tableState } = jobsTableSearch.createControls(rawSearch, (update) => {
    void navigate({ search: update });
  });

  const handlersQuery = $api.useQuery("get", "/api/monitor/jobs/handlers");
  const jobsQuery = $api.useQuery("get", "/api/monitor/jobs", {
    params: {
      query: {
        page: search.page,
        pageSize: search.pageSize,
        ...(search.keyword ? { keyword: search.keyword } : {}),
        ...(search.jobGroup ? { jobGroup: search.jobGroup } : {}),
        ...(search.status ? { status: search.status } : {}),
        ...(search.handlerKey ? { handlerKey: search.handlerKey } : {}),
        ...(search.sortBy ? { sortBy: search.sortBy, sortOrder: search.sortOrder } : {}),
      },
    },
  });

  const jobs = jobsQuery.data?.items ?? EMPTY_JOBS;
  const handlers = handlersQuery.data?.items ?? EMPTY_HANDLERS;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<ScheduledJobItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduledJobItem | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const statusAction = useApiAction();
  const runAction = useApiAction();
  const deleteAction = useApiAction();
  const [runTarget, setRunTarget] = useState<ScheduledJobItem | null>(null);
  const [runConfirmOpen, setRunConfirmOpen] = useState(false);

  const handlerFilterOptions = useMemo(
    () =>
      handlers.map((item) => ({
        label: item.name,
        value: item.handlerKey,
      })),
    [handlers],
  );

  const groupFilterOptions = useMemo(() => {
    const groups = new Set<string>(["default"]);
    if (search.jobGroup) groups.add(search.jobGroup);
    for (const job of jobs) {
      groups.add(job.jobGroup);
    }
    return Array.from(groups)
      .sort()
      .map((group) => ({ label: group, value: group }));
  }, [jobs, search.jobGroup]);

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
        fallbackError: "切换定时任务状态失败",
        successMessage:
          nextStatus === SCHEDULED_JOB_STATUSES.ENABLED
            ? `已恢复定时任务「${job.name}」并同步至 BullMQ 调度器`
            : `已暂停定时任务「${job.name}」并从 BullMQ 调度器移除`,
        invalidateKeys: INVALIDATE_SCOPES.jobs,
      },
    );
  };

  const handleConfirmRun = async () => {
    if (!runTarget) return;
    await runAction.run(
      (api) =>
        api.POST("/api/monitor/jobs/{id}/run", {
          params: { path: { id: runTarget.id } },
        }),
      {
        fallbackError: "立即执行定时任务失败",
        successMessage: `已投递「${runTarget.name}」立即执行一次，稍后可在任务日志中查看结果`,
        invalidateKeys: INVALIDATE_SCOPES.jobLogs,
        onSuccess: () => setRunConfirmOpen(false),
      },
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await deleteAction.run(
      (api) =>
        api.DELETE("/api/monitor/jobs/{id}", {
          params: { path: { id: deleteTarget.id } },
        }),
      {
        fallbackError: "删除定时任务失败",
        successMessage: `已删除定时任务「${deleteTarget.name}」并清理对应调度器`,
        invalidateKeys: INVALIDATE_SCOPES.jobs,
        onSuccess: () => setDeleteOpen(false),
      },
    );
  };

  const columns: DataTableColumnDefList<ScheduledJobItem> = [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title="任务名称" />,
      meta: { label: "任务名称" },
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
      header: "分组",
      enableSorting: false,
      meta: { label: "分组" },
      cell: ({ row }) => <DictBadge variant="secondary">{row.original.jobGroup}</DictBadge>,
    },
    {
      accessorKey: "handlerKey",
      header: "白名单处理器",
      enableSorting: false,
      meta: { label: "白名单处理器" },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="text-xs font-medium">{row.original.handlerName ?? "未注册处理器"}</div>
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            {row.original.handlerKey}
          </code>
        </div>
      ),
    },
    {
      accessorKey: "payload",
      header: "参数载荷",
      enableSorting: false,
      meta: { label: "参数载荷" },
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
      header: "Cron 表达式 / 下次触发",
      enableSorting: false,
      meta: { label: "Cron 表达式" },
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
            {row.original.cronExpression}
          </code>
          <div className="text-[11px] text-muted-foreground">
            {row.original.nextRunAt
              ? `下次：${formatDateTime(row.original.nextRunAt)}`
              : "已暂停调度"}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "status",
      header: "调度状态",
      enableSorting: false,
      meta: { label: "调度状态" },
      cell: ({ row }) => (
        <DictBadge
          variant={row.original.status === SCHEDULED_JOB_STATUSES.ENABLED ? "success" : "warning"}
        >
          {row.original.status === SCHEDULED_JOB_STATUSES.ENABLED ? "启用中" : "已暂停"}
        </DictBadge>
      ),
    },
    {
      accessorKey: "retryAttempts",
      header: "重试 / 超时",
      enableSorting: false,
      meta: { label: "重试 / 超时" },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>重试 {row.original.retryAttempts} 次</div>
          <div className="text-[11px]">
            {row.original.timeoutMs ? `${row.original.timeoutMs} ms` : "默认不限时"}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "updatedAt",
      header: ({ column }) => <DataTableColumnHeader column={column} title="最近更新" />,
      meta: { label: "最近更新" },
      cell: ({ row }) => (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <div>{formatDateTime(row.original.updatedAt)}</div>
          {row.original.createdByName ? (
            <div className="text-[11px]">创建人：{row.original.createdByName}</div>
          ) : null}
        </div>
      ),
    },
    createActionsColumn<ScheduledJobItem>({
      header: "操作",
      maxInline: 2,
      actions: [
        {
          id: "run-now",
          label: "立即执行",
          hidden: !canRunJob,
          disabled: runAction.pending,
          onSelect: (targetRow) => {
            setRunTarget(targetRow.original);
            setRunConfirmOpen(true);
          },
        },
        {
          id: "pause",
          label: "暂停",
          hidden: (targetRow) =>
            !canUpdateJob || targetRow.original.status !== SCHEDULED_JOB_STATUSES.ENABLED,
          disabled: statusAction.pending,
          onSelect: (targetRow) => {
            void handleToggleStatus(targetRow.original);
          },
        },
        {
          id: "resume",
          label: "恢复",
          hidden: (targetRow) =>
            !canUpdateJob || targetRow.original.status !== SCHEDULED_JOB_STATUSES.PAUSED,
          disabled: statusAction.pending,
          onSelect: (targetRow) => {
            void handleToggleStatus(targetRow.original);
          },
        },
        {
          id: "logs",
          label: "查看日志",
          hidden: !canViewJobLogs,
          onSelect: (targetRow) => {
            void navigate({
              to: "/monitor/job-logs",
              search: { jobId: targetRow.original.id, page: 1 },
            });
          },
        },
        {
          id: "edit",
          label: "编辑",
          hidden: !canUpdateJob,
          onSelect: (targetRow) => {
            setEditingJob(targetRow.original);
            setDialogOpen(true);
          },
        },
        { type: "separator" },
        {
          id: "delete",
          label: "删除",
          hidden: !canDeleteJob,
          destructive: true,
          onSelect: (targetRow) => {
            setDeleteTarget(targetRow.original);
            setDeleteOpen(true);
          },
        },
      ],
    }),
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">定时任务</h1>
          <p className="text-xs text-muted-foreground">
            基于 BullMQ Job Scheduler 实现多副本防重调度；仅允许执行后端显式注册的白名单处理器。
          </p>
        </div>

        <div className="flex items-center gap-2">
          <QueueBoardLink />
          <Can permission={PERMISSIONS.MONITOR_JOB_CREATE}>
            <Button
              onClick={() => {
                setEditingJob(null);
                setDialogOpen(true);
              }}
              size="sm"
              type="button"
            >
              新增定时任务
            </Button>
          </Can>
        </div>
      </div>

      {jobsQuery.isError ? (
        <QueryErrorAlert
          message="加载定时任务列表失败，请稍后重试。"
          onRetry={() => void jobsQuery.refetch()}
        />
      ) : null}

      <DataTable
        columns={columns}
        data={jobs}
        enableMultiSort={false}
        enablePagination
        getRowId={(row) => String(row.id)}
        loading={jobsQuery.isPending}
        manualFiltering
        manualPagination
        manualSorting
        rowCount={jobsQuery.data?.total ?? 0}
        {...tableState}
      >
        <DataTableToolbar>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <DataTableSearch
              aria-label="搜索定时任务"
              placeholder="搜索任务名称、分组、处理器或备注…"
            />
            <DataTableFacetedFilter
              columnId="status"
              options={[
                { label: "启用中", value: SCHEDULED_JOB_STATUSES.ENABLED },
                { label: "已暂停", value: SCHEDULED_JOB_STATUSES.PAUSED },
              ]}
              selectionMode="single"
              showCounts={false}
              title="调度状态"
            />
            {handlerFilterOptions.length > 0 ? (
              <DataTableFacetedFilter
                columnId="handlerKey"
                options={handlerFilterOptions}
                selectionMode="single"
                showCounts={false}
                title="处理器"
              />
            ) : null}
            <DataTableFacetedFilter
              columnId="jobGroup"
              options={groupFilterOptions}
              selectionMode="single"
              showCounts={false}
              title="分组"
            />
          </div>
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
        <DataTablePagination />
      </DataTable>

      {dialogOpen ? (
        <JobFormDialog
          editing={editingJob}
          handlers={handlers}
          key={editingJob ? `edit-${editingJob.id}` : "create"}
          onOpenChange={setDialogOpen}
          open={dialogOpen}
        />
      ) : null}

      <ConfirmDialog
        confirmText="立即执行"
        description={
          runTarget
            ? `确定立即手动触发一次定时任务「${runTarget.name}」(${runTarget.handlerKey}) 吗？本次执行将标记为手动触发并写入任务日志。`
            : undefined
        }
        loading={runAction.pending}
        onConfirm={handleConfirmRun}
        onOpenChange={setRunConfirmOpen}
        open={runConfirmOpen}
        title="立即执行定时任务"
      />

      <ConfirmDialog
        confirmText="确认删除"
        description={
          deleteTarget
            ? `确定删除定时任务「${deleteTarget.name}」吗？删除后将立即从 BullMQ 调度器移除且不可恢复。`
            : undefined
        }
        loading={deleteAction.pending}
        onConfirm={handleConfirmDelete}
        onOpenChange={setDeleteOpen}
        open={deleteOpen}
        title="删除定时任务"
        variant="destructive"
      />
    </div>
  );
}
