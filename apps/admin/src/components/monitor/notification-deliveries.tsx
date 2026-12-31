import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS, MAX_NOTIFICATION_REPLAY_BATCH } from "@tenson/shared";
import {
  useDataTable,
  createActionsColumn,
  DataTableFacetedFilter,
  type DataTableColumnDefList,
} from "@tenson/ui/blocks/data-table";
import { DictBadge, type DictBadgeVariant } from "@tenson/ui/blocks/dict-badge";
import { Button } from "@tenson/ui/components/button";
import { toast } from "@tenson/ui/components/toast";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../lib/api/api-action";
import { $api } from "../../lib/api/client";
import { INVALIDATE_SCOPES } from "../../lib/api/query-keys";
import { useHasPermission } from "../../lib/auth/authz";
import { useConfirmAction, type UseConfirmActionResult } from "../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../lib/i18n/date";
import {
  defineTableSearch,
  enumFilter,
  isoDateFilter,
  stringFilter,
} from "../../lib/table/table-search";
import { ConfirmActionDialog } from "../feedback/confirm-action-dialog";
import { RefreshButton } from "../feedback/refresh-button";
import { LogDateRangeFilter } from "../logs/log-date-range-filter";
import { AdminPage, ServerDataTable } from "../table/server-data-table";

type Delivery = ApiComponents["schemas"]["NotificationDeliveryItem"];
const variants: Record<Delivery["status"], DictBadgeVariant> = {
  pending: "secondary",
  deferred: "secondary",
  delivering: "info",
  delivered: "success",
  failed: "warning",
  dead_letter: "destructive",
  cancelled: "secondary",
  skipped_preference: "secondary",
  skipped_quiet_hours: "secondary",
  skipped_degraded: "warning",
  skipped_no_destination: "warning",
};
const statuses = Object.keys(variants) as Delivery["status"][];
export const deliverySearch = defineTableSearch({
  columnFilters: ["status", "channel", "topicKey", "eventType"],
  filters: {
    keyword: stringFilter,
    status: enumFilter(statuses),
    channel: stringFilter,
    topicKey: stringFilter,
    eventType: stringFilter,
    createdFrom: isoDateFilter,
    createdTo: isoDateFilter,
  },
});

type BatchRequest = ApiComponents["schemas"]["NotificationBatchReplayRequest"];
type BatchTarget = { body: BatchRequest; count: number; clearSelection?: () => void };

function BatchConfirmation({ batch }: { batch: UseConfirmActionResult<BatchTarget> }) {
  const t = useTranslations("notificationDeliveries");
  return (
    <ConfirmActionDialog
      variant="default"
      controller={batch}
      title={({ body }) => t("filters" in body ? "matching" : "selected")}
      confirmText={t("confirmReplay")}
      description={({ body, count }) =>
        t("filters" in body ? "matchingHint" : "selectedHint", { count })
      }
      onConfirm={({ body, clearSelection }, run) =>
        run((api) => api.POST("/api/monitor/notifications/deliveries/batch-replay", { body }), {
          fallbackError: t("replayFailed"),
          successMessage: (result) => t("queued", { count: result!.enqueued }),
          invalidateKeys: INVALIDATE_SCOPES.notificationDeliveries,
          onSuccess: clearSelection,
        })
      }
    />
  );
}

type DeliveryControls = ReturnType<typeof deliverySearch.createControls>;

function ReplayMatching({
  disabled,
  query,
}: {
  disabled: boolean;
  query: DeliveryControls["query"];
}) {
  const t = useTranslations("notificationDeliveries");
  const batch = useConfirmAction<BatchTarget>();
  const preview = useApiAction();
  function previewMatching() {
    const { channel, eventType, topicKey, keyword, createdFrom, createdTo } = query;
    const filters = {
      channel,
      eventType,
      topicKey,
      keyword,
      createdFrom,
      createdTo,
      status: "dead_letter" as const,
    };
    void preview.run(
      (api) =>
        api.POST("/api/monitor/notifications/deliveries/batch-replay", {
          body: { filters, dryRun: true },
        }),
      {
        fallbackError: t("replayFailed"),
        onSuccess: (result) => {
          const { matched, limit } = result!;
          if (!matched) {
            toast.info(t("noMatches"));
          } else if (matched > limit) {
            toast.error(t("overLimit", { count: matched, limit }));
          } else {
            batch.request({ body: { filters, dryRun: false }, count: matched });
          }
        },
      },
    );
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || preview.pending}
        onClick={previewMatching}
      >
        {t("matching")}
      </Button>
      <BatchConfirmation batch={batch} />
    </>
  );
}

function ReplayToolbar({
  disabled,
  query,
  filterKey,
}: {
  disabled: boolean;
  query: DeliveryControls["query"];
  filterKey: string;
}) {
  const { table } = useDataTable<Delivery>();
  // A changed filter or explicit selection invalidates any outstanding preview and its confirmation.
  return (
    <table.Subscribe source={table.atoms.rowSelection}>
      {() =>
        table.getSelectedRowIds().length ? null : (
          <ReplayMatching key={filterKey} disabled={disabled} query={query} />
        )
      }
    </table.Subscribe>
  );
}

export function NotificationDeliveries({ query, tableState, updateSearch }: DeliveryControls) {
  const t = useTranslations("notificationDeliveries");
  const canReplay = useHasPermission(PERMISSIONS.MONITOR_NOTIFICATION_REPLAY);
  const batch = useConfirmAction<BatchTarget>();
  const canBatchReplay =
    canReplay && (query.status === undefined || query.status === "dead_letter");
  const single = useConfirmAction<Delivery>();
  const format = useAdminDateTime();
  const list = $api.useQuery("get", "/api/monitor/notifications/deliveries", { params: { query } });
  const channels = new Map(list.data?.channels.map(({ key, label }) => [key, label]));
  const topics = new Map(list.data?.topics.map(({ key, label }) => [key, label]));
  const facets = {
    status: statuses.map((value) => ({ value, label: t(`states.${value}`) })),
    channel: Array.from(channels, ([value, label]) => ({ value, label })),
    topicKey: Array.from(topics, ([value, label]) => ({ value, label })),
    eventType: (list.data?.eventTypes ?? []).map((value) => ({ value, label: value })),
  };
  const columns: DataTableColumnDefList<Delivery> = [
    {
      accessorKey: "status",
      header: t("status"),
      size: 140,
      cell: ({
        row: {
          original: { status },
        },
      }) => (
        <DictBadge
          className="data-[variant=warning]:text-amber-800 dark:data-[variant=warning]:text-amber-400"
          variant={variants[status]}
        >
          {t(`states.${status}`)}
        </DictBadge>
      ),
    },
    {
      accessorKey: "channel",
      header: t("channel"),
      cell: ({
        row: {
          original: { channel },
        },
      }) => channels.get(channel) ?? channel,
    },
    {
      accessorKey: "destinationMasked",
      header: t("destination"),
      size: 200,
      cell: ({ row }) => row.original.destinationMasked ?? "—",
    },
    {
      accessorKey: "topicKey",
      header: t("topicKey"),
      size: 180,
      cell: ({
        row: {
          original: { topicKey },
        },
      }) => topics.get(topicKey) ?? topicKey,
    },
    { accessorKey: "eventType", header: t("eventType"), size: 210 },
    {
      accessorKey: "attempts",
      header: t("attempts"),
      size: 110,
      cell: ({ row }) => `${row.original.attempts} / ${row.original.maxAttempts}`,
    },
    {
      accessorKey: "errorSummary",
      header: t("error"),
      size: 280,
      cell: ({ row }) => (
        <span className="block text-xs whitespace-normal">{row.original.errorSummary ?? "—"}</span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: t("created"),
      size: 180,
      cell: ({ row }) => format(row.original.createdAt),
    },
    {
      accessorKey: "nextAttemptAt",
      header: t("nextAttempt"),
      size: 180,
      cell: ({ row }) => (row.original.nextAttemptAt ? format(row.original.nextAttemptAt) : "—"),
    },
    {
      accessorKey: "deliveredAt",
      header: t("delivered"),
      size: 180,
      cell: ({ row }) => (row.original.deliveredAt ? format(row.original.deliveredAt) : "—"),
    },
    { accessorKey: "id", header: t("id"), size: 310 },
    {
      accessorKey: "replayedFromId",
      header: t("replayedFrom"),
      size: 310,
      cell: ({ row }) => row.original.replayedFromId ?? "—",
    },
    ...(canReplay
      ? [
          createActionsColumn<Delivery>({
            header: t("actions"),
            rowLabel: ({ original }) => original.id,
            actions: ({ original }) => [
              {
                id: "replay",
                label: t("replay"),
                destructive: true,
                hidden: !original.replayable,
                onSelect: () => single.request(original),
              },
            ],
          }),
        ]
      : []),
  ];
  return (
    <AdminPage
      className="[--muted-foreground:color-mix(in_oklab,var(--foreground)_68%,var(--background))] **:focus-visible:ring-foreground/70"
      title={t("title")}
      description={t("description")}
      actions={<RefreshButton refreshing={list.isFetching} onRefresh={() => list.refetch()} />}
    >
      <ServerDataTable
        columns={columns}
        tableState={tableState}
        data={list.data?.items}
        total={list.data?.total}
        loading={list.isPending}
        isError={list.isError}
        toolbarActions={
          canBatchReplay ? (
            <ReplayToolbar
              disabled={list.isFetching || !list.data?.total}
              query={query}
              filterKey={tableState.filterKey}
            />
          ) : undefined
        }
        selection={
          canBatchReplay
            ? {
                canSelect: (row) => row.replayable,
                selectRowLabel: (row) => t("select", { id: row.id }),
                actions: ({ selectedRows, clearSelection }) => (
                  <>
                    {selectedRows.length > MAX_NOTIFICATION_REPLAY_BATCH && (
                      <span role="alert">
                        {t("limit", { limit: MAX_NOTIFICATION_REPLAY_BATCH })}
                      </span>
                    )}
                    <Button
                      size="sm"
                      disabled={selectedRows.length > MAX_NOTIFICATION_REPLAY_BATCH}
                      onClick={() =>
                        batch.request({
                          body: { deliveryIds: selectedRows.map(({ id }) => id), dryRun: false },
                          count: selectedRows.length,
                          clearSelection,
                        })
                      }
                    >
                      {t("selected")}
                    </Button>
                  </>
                ),
              }
            : undefined
        }
        defaultColumnPinning={{ start: [], end: canReplay ? ["actions"] : [] }}
        getRowId={(row) => row.id}
        errorMessage={t("loadFailed")}
        onRetry={() => void list.refetch()}
        enableSorting={false}
        searchPlaceholder={t("search")}
        filters={
          <>
            {(["status", "channel", "topicKey", "eventType"] as const).map((field) => (
              <DataTableFacetedFilter
                key={field}
                columnId={field}
                title={t(field)}
                selectionMode="single"
                showCounts={false}
                options={facets[field]}
              />
            ))}
            <LogDateRangeFilter
              startAt={query.createdFrom}
              endAt={query.createdTo}
              onChange={({ startAt, endBefore }) =>
                updateSearch({
                  page: 1,
                  createdFrom: startAt,
                  // The picker emits the next midnight. Delivery filters include the upper bound.
                  createdTo: endBefore
                    ? new Date(Date.parse(endBefore) - 1).toISOString()
                    : undefined,
                })
              }
            />
          </>
        }
      />
      <ConfirmActionDialog
        variant="default"
        controller={single}
        title={t("confirmTitle")}
        confirmText={t("confirmReplay")}
        description={(row) =>
          t("singleHint", { id: row.id, destination: row.destinationMasked ?? row.channel })
        }
        onConfirm={({ id }, run) =>
          run(
            (api) =>
              api.POST("/api/monitor/notifications/deliveries/{id}/replay", {
                params: { path: { id } },
              }),
            {
              fallbackError: t("replayFailed"),
              successMessage: t("success"),
              invalidateKeys: INVALIDATE_SCOPES.notificationDeliveries,
            },
          )
        }
      />
      <BatchConfirmation batch={batch} />
    </AdminPage>
  );
}
