import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PERMISSIONS, WEBHOOK_DELIVERY_STATUSES } from "@tenson/shared";
import {
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
} from "@tenson/ui/blocks/data-table";
import { Button } from "@tenson/ui/components/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@tenson/ui/components/tabs";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/auth/can";
import { QueryErrorAlert } from "../../../components/feedback/query-error-alert";
import { RefreshButton } from "../../../components/feedback/refresh-button";
import { LogDateRangeFilter } from "../../../components/logs/log-date-range-filter";
import {
  REPLAY_LIMIT,
  type ReplayFilters,
  ReplayMatchingButton,
  ReplayMatchingDialog,
  type ReplayResult,
  ReplayResultBanner,
} from "../../../components/system/webhooks/batch-replay";
import { useWebhookColumns } from "../../../components/system/webhooks/columns";
import { WebhookDeliveryDetailSheet } from "../../../components/system/webhooks/delivery-detail";
import {
  isReplayable,
  DELIVERY_STATUS_BADGE,
} from "../../../components/system/webhooks/delivery-status";
import {
  type ReplaySelection,
  ReplaySelectedDialog,
} from "../../../components/system/webhooks/replay-selected-dialog";
import {
  SigningSecretDialog,
  SubscriptionConfirmDialog,
} from "../../../components/system/webhooks/subscription-dialogs";
import { WebhookSubscriptionModal } from "../../../components/system/webhooks/subscription-form";
import type {
  WebhookConfirmAction,
  WebhookSubscriptionItem,
} from "../../../components/system/webhooks/subscriptions";
import { webhooksTableSearch } from "../../../components/system/webhooks/table-search";
import {
  AdminPage,
  ServerDataTable,
  type ServerTableSelectionHandle,
} from "../../../components/table/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api/client";
import { requirePermission, useHasPermission } from "../../../lib/auth/authz";
import { useConfirmAction } from "../../../lib/hooks/confirm-action";

export const Route = createFileRoute("/_dashboard/system/webhooks")({
  validateSearch: webhooksTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_WEBHOOK_LIST),
  staticData: { breadcrumb: "operations.webhooksTitle" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.webhooksTitle") }],
  }),
  component: WebhooksPage,
});

function WebhooksPage() {
  const t = useTranslations("operations");
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = webhooksTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  const activeTab = search.tab ?? "subscriptions";

  const canReplay = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_REPLAY);

  const confirm = useConfirmAction<WebhookConfirmAction>();

  const selection = useRef<ServerTableSelectionHandle>(null);
  const replaySelected = useConfirmAction<ReplaySelection>();
  const [replayFilters, setReplayFilters] = useState<ReplayFilters>();
  const [replayResult, setReplayResult] = useState<ReplayResult>();

  const [modalOpen, setModalOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<WebhookSubscriptionItem | null>(null);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);
  const [detailDeliveryId, setDetailDeliveryId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const eventsQuery = $api.useQuery("get", "/api/webhooks/events");
  const subscriptionsQuery = $api.useQuery("get", "/api/webhooks", {
    params: {
      query: {
        page: activeTab === "subscriptions" ? query.page : 1,
        pageSize: activeTab === "subscriptions" ? query.pageSize : 100,
        keyword: activeTab === "subscriptions" ? search.keyword : undefined,
      },
    },
  });
  const { subscriptionId, eventType, createdFrom, createdTo, status } = search;
  const replayStatus = status ?? "dead_letter";
  const canBatchReplay = canReplay && isReplayable(replayStatus);
  const deliveryFilters = { subscriptionId, eventType, createdFrom, createdTo };
  const deliveriesQuery = $api.useQuery(
    "get",
    "/api/webhooks/deliveries",
    {
      params: {
        query: {
          page: query.page,
          pageSize: query.pageSize,
          ...deliveryFilters,
          status,
        },
      },
    },
    { enabled: activeTab === "deliveries" },
  );

  const subscriptionFilterOptions: DataTableFacetedFilterOption[] = [];
  const seenSubscriptions = new Set<number>();
  for (const sub of subscriptionsQuery.data?.items ?? []) {
    seenSubscriptions.add(sub.id);
    subscriptionFilterOptions.push({ value: String(sub.id), label: sub.name });
  }
  if (search.subscriptionId !== undefined && !seenSubscriptions.has(search.subscriptionId)) {
    subscriptionFilterOptions.push({
      value: String(search.subscriptionId),
      label: `#${search.subscriptionId}`,
    });
  }

  const statusFilterOptions: DataTableFacetedFilterOption[] = WEBHOOK_DELIVERY_STATUSES.map(
    (status) => ({
      value: status,
      label: t(DELIVERY_STATUS_BADGE[status].labelKey as "webhooksStatusPending"),
    }),
  );

  const groups = eventsQuery.data?.groups;
  const eventTypeFilterOptions: DataTableFacetedFilterOption[] = (groups ?? []).flatMap(
    ({ label: groupLabel, events }) =>
      events.map(({ type, label }) => ({ value: type, label, group: groupLabel })),
  );
  const registeredTypes = new Set(eventTypeFilterOptions.map(({ value }) => value));
  eventTypeFilterOptions.push({ value: "webhook.test", label: t("webhooksTestEvent") });

  const { subscriptionColumns, deliveryColumns } = useWebhookColumns({
    groups,
    registeredTypes,
    canReplay,
    selection,
    confirm,
    onEdit: (sub) => {
      setEditTarget(sub);
      setModalOpen(true);
    },
    onDeliveries: (sub) =>
      updateSearch({
        tab: "deliveries",
        subscriptionId: sub.id,
        keyword: undefined,
        page: 1,
      }),
    onDetail: (delivery) => {
      setDetailDeliveryId(delivery.id);
      setDetailOpen(true);
    },
  });
  return (
    <AdminPage
      actions={
        <>
          <RefreshButton
            refreshing={
              subscriptionsQuery.isFetching || eventsQuery.isFetching || deliveriesQuery.isFetching
            }
            onRefresh={() =>
              Promise.all([
                subscriptionsQuery.refetch(),
                eventsQuery.refetch(),
                activeTab === "deliveries" && deliveriesQuery.refetch(),
              ])
            }
          />
          <Can permission={PERMISSIONS.SYSTEM_WEBHOOK_CREATE}>
            <Button
              disabled={!groups?.length}
              onClick={() => {
                setEditTarget(null);
                setModalOpen(true);
              }}
              size="sm"
              type="button"
            >
              {t("webhooksCreate")}
            </Button>
          </Can>
        </>
      }
      description={t("webhooksDescription")}
      title={t("webhooksTitle")}
    >
      {eventsQuery.isError && (
        <QueryErrorAlert
          message={t("webhooksEventsLoadFailed")}
          onRetry={() => void eventsQuery.refetch()}
        />
      )}
      <Tabs
        className="gap-4"
        onValueChange={(next) => {
          if (next === "subscriptions" || next === "deliveries") {
            updateSearch({
              tab: next,
              page: 1,
              keyword: next === "subscriptions" ? search.keyword : undefined,
              subscriptionId: next === "deliveries" ? search.subscriptionId : undefined,
              status: next === "deliveries" ? search.status : undefined,
              eventType: next === "deliveries" ? eventType : undefined,
              createdFrom: next === "deliveries" ? createdFrom : undefined,
              createdTo: next === "deliveries" ? createdTo : undefined,
            });
          }
        }}
        value={activeTab}
      >
        <TabsList className="border-b" variant="line">
          <TabsTrigger value="subscriptions">{t("webhooksTabSubscriptions")}</TabsTrigger>
          <TabsTrigger value="deliveries">{t("webhooksTabDeliveries")}</TabsTrigger>
        </TabsList>

        <TabsContent value="subscriptions">
          <ServerDataTable
            columns={subscriptionColumns}
            data={subscriptionsQuery.data?.items}
            defaultColumnPinning={{ start: [], end: ["actions"] }}
            enableSorting={false}
            errorMessage={t("webhooksLoadFailed")}
            getRowId={(row) => String(row.id)}
            isError={subscriptionsQuery.isError}
            loading={subscriptionsQuery.isPending}
            onRetry={() => void subscriptionsQuery.refetch()}
            preferenceKey="/system/webhooks#subscriptions"
            searchAriaLabel={t("webhooksSearchLabel")}
            searchPlaceholder={t("webhooksSearchPlaceholder")}
            tableState={tableState}
            total={subscriptionsQuery.data?.total}
          />
        </TabsContent>

        <TabsContent value="deliveries">
          {replayResult && (
            <ReplayResultBanner
              result={replayResult}
              onDismiss={() => setReplayResult(undefined)}
            />
          )}
          <ServerDataTable
            columns={deliveryColumns}
            data={deliveriesQuery.data?.items}
            defaultColumnPinning={{ start: [], end: ["actions"] }}
            enableSorting={false}
            errorMessage={t("webhooksDeliveriesLoadFailed")}
            filters={
              <>
                <DataTableFacetedFilter
                  columnId="subscriptionId"
                  disabled={subscriptionsQuery.isPending && subscriptionFilterOptions.length === 0}
                  options={subscriptionFilterOptions}
                  selectionMode="single"
                  showCounts={false}
                  title={t("webhooksDeliveriesSubscription")}
                />
                <DataTableFacetedFilter
                  columnId="status"
                  options={statusFilterOptions}
                  selectionMode="single"
                  showCounts={false}
                  title={t("webhooksDeliveriesStatus")}
                />
                <DataTableFacetedFilter
                  columnId="eventType"
                  disabled={eventsQuery.isPending}
                  options={eventTypeFilterOptions}
                  selectionMode="single"
                  showCounts={false}
                  title={t("webhooksDeliveriesEventType")}
                />
                <LogDateRangeFilter
                  startAt={createdFrom}
                  endAt={createdTo}
                  onChange={({ startAt, endBefore }) =>
                    updateSearch({
                      createdFrom: startAt,
                      // 日期控件返回次日零点，投递查询与重放接口均包含结束时刻。
                      createdTo: endBefore
                        ? new Date(Date.parse(endBefore) - 1).toISOString()
                        : undefined,
                      page: 1,
                    })
                  }
                />
              </>
            }
            getRowId={(row) => row.id}
            isError={deliveriesQuery.isError}
            loading={deliveriesQuery.isPending}
            onRetry={() => void deliveriesQuery.refetch()}
            preferenceKey="/system/webhooks#deliveries"
            toolbarActions={
              canBatchReplay ? (
                <ReplayMatchingButton
                  disabled={
                    deliveriesQuery.isFetching ||
                    deliveriesQuery.isError ||
                    !deliveriesQuery.data?.total
                  }
                  onClick={() => setReplayFilters({ ...deliveryFilters, status: replayStatus })}
                />
              ) : undefined
            }
            selection={
              canBatchReplay
                ? {
                    ref: selection,
                    canSelect: (delivery) => isReplayable(delivery.status),
                    selectRowLabel: (delivery) => t("webhooksSelectDelivery", { id: delivery.id }),
                    actions: ({ selectedRows, clearSelection }) => (
                      <>
                        {selectedRows.length > REPLAY_LIMIT && (
                          <span role="alert" className="text-xs">
                            {t("webhooksReplayLimit", { limit: REPLAY_LIMIT })}
                          </span>
                        )}
                        <Button
                          size="sm"
                          disabled={selectedRows.length > REPLAY_LIMIT}
                          onClick={() =>
                            replaySelected.request({
                              deliveryIds: selectedRows.map(({ id }) => id),
                              clearSelection,
                            })
                          }
                        >
                          {t("webhooksReplaySelected")}
                        </Button>
                      </>
                    ),
                  }
                : undefined
            }
            tableState={tableState}
            total={deliveriesQuery.data?.total}
          />
        </TabsContent>
      </Tabs>

      {canReplay && replayFilters && (
        <ReplayMatchingDialog
          filters={replayFilters}
          onClose={() => setReplayFilters(undefined)}
          onResult={setReplayResult}
        />
      )}
      <ReplaySelectedDialog replaySelected={replaySelected} setReplayResult={setReplayResult} />

      {modalOpen && groups ? (
        <WebhookSubscriptionModal
          groups={groups}
          registeredTypes={registeredTypes}
          onCreatedSecret={setRevealedSecret}
          onOpenChange={setModalOpen}
          open={modalOpen}
          target={editTarget}
        />
      ) : null}

      <SigningSecretDialog revealedSecret={revealedSecret} setRevealedSecret={setRevealedSecret} />

      <WebhookDeliveryDetailSheet
        deliveryId={detailDeliveryId}
        onOpenChange={setDetailOpen}
        open={detailOpen}
      />

      <SubscriptionConfirmDialog confirm={confirm} setRevealedSecret={setRevealedSecret} />
    </AdminPage>
  );
}
