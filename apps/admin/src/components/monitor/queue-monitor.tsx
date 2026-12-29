import { ArrowUpRight01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Link } from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSION_CATALOG, PERMISSIONS } from "@tenson/shared";
import {
  createActionsColumn,
  type DataTableColumnDef,
  type DataTableColumnDefList,
  DataTableContent,
  DataTableToolbar,
  DataTableViewOptions,
} from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { buttonVariants } from "@tenson/ui/components/button";
import { Skeleton } from "@tenson/ui/components/skeleton";
import { useTranslations } from "use-intl";

import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useHasPermission } from "../../lib/auth/authz";
import { useConfirmAction } from "../../lib/hooks/confirm-action";
import { useAdminFormat } from "../../lib/i18n/format";
import { isMenuLeafRoutePath } from "../../lib/layout/menu";
import { Can } from "../auth/can";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { QueryErrorAlert } from "../feedback/query-error-alert";
import { RefreshButton } from "../feedback/refresh-button";
import { AdminDataTable } from "../table/admin-data-table";
import { AdminPage } from "../table/server-data-table";
import { QueueJobs, queueSearch } from "./queue-jobs";

export { queueSearch };
export type QueueSearch = ReturnType<typeof queueSearch.validateSearch>;
type Queue = ApiComponents["schemas"]["QueueOverview"];
const empty: Queue[] = [];
const counts = ["waiting", "active", "delayed", "failed", "paused", "completed"] as const;

export function RelatedConsole({
  route,
  queueName,
  appearance = "link",
}: {
  route: string;
  queueName: string;
  appearance?: "link" | "button";
}) {
  const t = useTranslations("queues");
  const { pathname: to, hash, searchParams } = new URL(route, "https://admin.local");
  if (!isMenuLeafRoutePath(to)) return null;
  const permission = PERMISSION_CATALOG.find((entry) => entry.routeKey === to)?.code;
  if (!permission) return null;
  const search = Object.fromEntries(searchParams);
  const required = [permission];
  if (hash === "#imports") required.push(PERMISSIONS.SYSTEM_USER_IMPORT);
  if (search.view === "datasets") required.push(PERMISSIONS.AGENT_EVALUATION_LIST);
  return (
    <Can permission={required}>
      <Link
        aria-label={`${t("console")} · ${queueName}`}
        to={to}
        hash={hash.slice(1)}
        search={search}
        className={
          appearance === "button"
            ? buttonVariants({ size: "sm", variant: "outline" })
            : "inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        }
      >
        {t("console")}
        <HugeiconsIcon aria-hidden icon={ArrowUpRight01Icon} className="size-3.5" />
      </Link>
    </Can>
  );
}

export function QueueMonitor({
  rawSearch,
  onNavigate,
}: {
  rawSearch: QueueSearch;
  onNavigate: Parameters<typeof queueSearch.createControls>[1];
}) {
  const t = useTranslations("queues");
  const { formatNumber } = useAdminFormat();
  const canOperate = useHasPermission(PERMISSIONS.MONITOR_QUEUE_OPERATE);
  const confirm = useConfirmAction<Queue>();
  const overview = $api.useQuery("get", "/api/monitor/queues");
  const error = overview.isError && (
    <QueryErrorAlert message={t("loadFailed")} onRetry={() => void overview.refetch()} />
  );
  const queue = overview.data?.items.find((item) => item.name === rawSearch.queue);
  if (queue) {
    return (
      <QueueJobs
        key={queue.name}
        queue={queue}
        controls={queueSearch.createControls(rawSearch, onNavigate)}
        onBack={() => onNavigate(() => ({}))}
        notice={error}
        relatedConsole={
          queue.relatedRoute ? (
            <RelatedConsole queueName={queue.name} appearance="button" route={queue.relatedRoute} />
          ) : undefined
        }
      />
    );
  }
  if (rawSearch.queue && overview.isPending) {
    return <Skeleton className="my-6 h-64 w-full" aria-label={t("loading")} />;
  }

  const columns: DataTableColumnDefList<Queue> = [
    {
      accessorKey: "name",
      header: t("name"),
      size: 210,
      cell: ({ row: { original } }) => (
        <div className="flex flex-col gap-1">
          <span className="font-mono text-xs font-medium">{original.name}</span>
          {original.relatedRoute && (
            <RelatedConsole queueName={original.name} route={original.relatedRoute} />
          )}
        </div>
      ),
    },
    {
      accessorKey: "managementMode",
      header: t("management"),
      size: 128,
      cell: ({ row }) => (
        <DictBadge variant={row.original.managementMode === "db_managed" ? "secondary" : "info"}>
          {t(row.original.managementMode)}
        </DictBadge>
      ),
    },
    {
      id: "processing",
      accessorKey: "paused",
      header: t("processing"),
      size: 100,
      cell: ({ row }) => (
        <DictBadge variant={row.original.paused ? "warning" : "success"}>
          {t(row.original.paused ? "pausedState" : "running")}
        </DictBadge>
      ),
    },
    ...counts.map((status): DataTableColumnDef<Queue> => ({
      id: status,
      header: t(status),
      size: 82,
      accessorFn: (item: Queue) => item.counts[status],
      cell: ({ row }) => {
        const count = row.original.counts[status];
        return (
          <span
            className={
              status === "failed" && count > 0
                ? "font-semibold text-destructive tabular-nums"
                : "tabular-nums"
            }
          >
            {formatNumber(count)}
          </span>
        );
      },
    })),
    createActionsColumn<Queue>({
      rowLabel: ({ original }) => original.name,
      header: t("actions"),
      maxInline: 1,
      actions: [
        {
          id: "inspect",
          label: t("inspect"),
          onSelect: ({ original }) => onNavigate(() => ({ queue: original.name })),
        },
        {
          id: "pause",
          label: t("pause"),
          destructive: true,
          hidden: ({ original }) => !canOperate || !original.allowPause || original.paused,
          onSelect: ({ original }) => confirm.request(original),
        },
        {
          id: "resume",
          label: t("resume"),
          hidden: ({ original }) => !canOperate || !original.allowPause || !original.paused,
          onSelect: ({ original }) => confirm.request(original),
        },
      ],
    }),
  ];

  return (
    <AdminPage
      title={t("title")}
      description={t("description")}
      actions={
        <RefreshButton onRefresh={() => overview.refetch()} refreshing={overview.isFetching} />
      }
    >
      {error}
      <AdminDataTable
        preferenceKey="monitor-queues-overview"
        columns={columns}
        data={overview.data?.items ?? empty}
        loading={overview.isFetching}
        getRowId={(item) => item.name}
        enablePagination={false}
        enableSorting={false}
        defaultColumnPinning={{ start: [], end: ["actions"] }}
      >
        <DataTableToolbar className="justify-end">
          <DataTableViewOptions />
        </DataTableToolbar>
        <DataTableContent />
      </AdminDataTable>
      <ConfirmActionDialog
        controller={confirm}
        title={(item) => t(item.paused ? "resumeTitle" : "pauseTitle", { name: item.name })}
        description={(item) => t(item.paused ? "resumeHint" : "pauseHint")}
        confirmText={(item) => t(item.paused ? "confirmResume" : "confirmPause")}
        variant={(item) => (item.paused ? "default" : "destructive")}
        onConfirm={(item, run) =>
          run(
            (api) =>
              api.POST(
                item.paused
                  ? "/api/monitor/queues/{queueName}/resume"
                  : "/api/monitor/queues/{queueName}/pause",
                { params: { path: { queueName: item.name } } },
              ),
            {
              fallbackError: t("operationFailed"),
              successMessage: t(item.paused ? "resumed" : "pausedSuccess", { name: item.name }),
              invalidateKeys: INVALIDATE_SCOPES.queues,
            },
          )
        }
      />
    </AdminPage>
  );
}
