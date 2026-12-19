import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ApiComponents } from "@workspace/api-client";
import {
  PERMISSIONS,
  REDACTED_VALUE,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_EVENT_TYPES,
  type WebhookDeliveryStatus,
  type WebhookEventType,
} from "@workspace/shared";
import {
  createActionsColumn,
  type DataTableColumnDefList,
  DataTableFacetedFilter,
  type DataTableFacetedFilterOption,
} from "@workspace/ui/blocks/data-table";
import { DictBadge, type DictBadgeVariant } from "@workspace/ui/blocks/dict-badge";
import { Button } from "@workspace/ui/components/button";
import { Checkbox } from "@workspace/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui/components/dialog";
import { FieldLabel, FieldTitle } from "@workspace/ui/components/field";
import { Input } from "@workspace/ui/components/input";
import { Label } from "@workspace/ui/components/label";
import { ScrollArea } from "@workspace/ui/components/scroll-area";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui/components/sheet";
import { Switch } from "@workspace/ui/components/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { toast } from "@workspace/ui/components/toast";
import { useState } from "react";
import { useTranslations } from "use-intl";

import { Can } from "../../../components/can";
import { ConfirmActionDialog } from "../../../components/confirm-action-dialog";
import { FormDialog } from "../../../components/form-dialog";
import { QueryErrorAlert } from "../../../components/query-error-alert";
import { AdminPage, ServerDataTable } from "../../../components/server-data-table";
import { getAdminDocumentTitle } from "../../../i18n/document-title";
import { $api } from "../../../lib/api";
import { useApiAction } from "../../../lib/api-action";
import { requirePermission, useHasPermission } from "../../../lib/authz";
import { useConfirmAction } from "../../../lib/confirm-action";
import { useAdminDateTime } from "../../../lib/date";
import { INVALIDATE_SCOPES } from "../../../lib/query-keys";
import {
  defineTableSearch,
  enumFilter,
  positiveIntFilter,
  stringFilter,
} from "../../../lib/table-search";

type WebhookSubscriptionItem = ApiComponents["schemas"]["WebhookSubscriptionItem"];
type WebhookDeliveryItem = ApiComponents["schemas"]["WebhookDeliveryItem"];

type WebhookConfirmAction =
  | { kind: "delete"; subscription: WebhookSubscriptionItem }
  | { kind: "rotate"; subscription: WebhookSubscriptionItem };

const TAB_VALUES = ["subscriptions", "deliveries"] as const;
const webhooksTableSearch = defineTableSearch({
  sortBy: [] as const,
  columnFilters: ["subscriptionId", "status", "eventType"],
  filters: {
    tab: enumFilter(TAB_VALUES),
    keyword: stringFilter,
    subscriptionId: positiveIntFilter,
    eventType: enumFilter(WEBHOOK_EVENT_TYPES),
    status: enumFilter(WEBHOOK_DELIVERY_STATUSES),
  },
});

const DELIVERY_STATUS_BADGE: Record<
  WebhookDeliveryStatus,
  { variant: DictBadgeVariant; labelKey: string }
> = {
  pending: { variant: "warning", labelKey: "webhooksStatusPending" },
  delivering: { variant: "info", labelKey: "webhooksStatusDelivering" },
  succeeded: { variant: "success", labelKey: "webhooksStatusSucceeded" },
  failed: { variant: "destructive", labelKey: "webhooksStatusFailed" },
  dead_letter: { variant: "destructive", labelKey: "webhooksStatusDeadLetter" },
};

export const Route = createFileRoute("/_dashboard/system/webhooks")({
  validateSearch: webhooksTableSearch.validateSearch,
  beforeLoad: requirePermission(PERMISSIONS.SYSTEM_WEBHOOK_LIST),
  staticData: { breadcrumb: "operations.webhooksTitle" },
  head: ({ match }) => ({
    meta: [{ title: getAdminDocumentTitle(match.context, "operations.webhooksTitle") }],
  }),
  component: WebhooksPage,
});

function WebhookSubscriptionModal({
  open,
  onOpenChange,
  target,
  availableEvents,
  onCreatedSecret,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: WebhookSubscriptionItem | null;
  availableEvents: readonly string[];
  onCreatedSecret: (secret: string) => void;
}) {
  const t = useTranslations("operations");
  const action = useApiAction();
  const [name, setName] = useState(target?.name ?? "");
  const [url, setUrl] = useState(target?.url ?? "");
  const [selectedEvents, setSelectedEvents] = useState<string[]>(
    target ? [...target.events] : availableEvents.slice(0, 1),
  );
  const [enabled, setEnabled] = useState(target?.enabled ?? true);
  const [timeoutMs, setTimeoutMs] = useState(String(target?.timeoutMs ?? 10000));
  const [maxAttempts, setMaxAttempts] = useState(String(target?.maxAttempts ?? 5));

  const toggleEvent = (eventType: string, checked: boolean) => {
    setSelectedEvents((current) =>
      checked
        ? current.includes(eventType)
          ? current
          : [...current, eventType]
        : current.filter((item) => item !== eventType),
    );
  };

  const handleSubmit = async () => {
    if (selectedEvents.length === 0) {
      toast.error(t("webhooksEventsRequired"));
      return;
    }
    const parsedTimeout = Number.parseInt(timeoutMs, 10);
    const parsedMaxAttempts = Number.parseInt(maxAttempts, 10);
    const body = {
      name: name.trim(),
      url: url.trim(),
      events: selectedEvents as Array<Exclude<WebhookEventType, "webhook.test">>,
      enabled,
      timeoutMs: Number.isFinite(parsedTimeout) ? parsedTimeout : 10000,
      maxAttempts: Number.isFinite(parsedMaxAttempts) ? parsedMaxAttempts : 5,
    };

    if (target) {
      const ok = await action.run(
        (api) =>
          api.PATCH("/api/webhooks/{id}", {
            params: { path: { id: target.id } },
            body,
          }),
        {
          fallbackError: t("webhooksUpdateFailed"),
          successMessage: t("webhooksUpdated", { name: body.name }),
          invalidateKeys: INVALIDATE_SCOPES.webhooks,
        },
      );
      if (ok) onOpenChange(false);
      return;
    }

    const ok = await action.run((api) => api.POST("/api/webhooks", { body }), {
      fallbackError: t("webhooksCreateFailed"),
      successMessage: t("webhooksCreated", { name: body.name }),
      invalidateKeys: INVALIDATE_SCOPES.webhooks,
      onSuccess: (created) => {
        if (created?.signingSecret && created.signingSecret !== REDACTED_VALUE) {
          onCreatedSecret(created.signingSecret);
        }
      },
    });
    if (ok) onOpenChange(false);
  };

  return (
    <FormDialog
      contentClassName="sm:max-w-lg"
      onOpenChange={onOpenChange}
      onSubmit={handleSubmit}
      open={open}
      pending={action.pending}
      submitDisabled={!name.trim() || !url.trim() || selectedEvents.length === 0}
      submitLabel={target ? t("saveChanges") : t("webhooksCreate")}
      title={target ? t("webhooksEdit") : t("webhooksCreate")}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-name" required>
            {t("webhooksName")}
          </FieldLabel>
          <Input
            id="webhook-name"
            onChange={(e) => setName(e.target.value)}
            placeholder={t("webhooksNamePlaceholder")}
            value={name}
          />
        </div>
        <div className="space-y-1.5">
          <FieldLabel htmlFor="webhook-url" required>
            {t("webhooksUrl")}
          </FieldLabel>
          <Input
            id="webhook-url"
            onChange={(e) => setUrl(e.target.value)}
            placeholder={t("webhooksUrlPlaceholder")}
            type="url"
            value={url}
          />
        </div>
        <fieldset aria-labelledby="webhook-events-label" className="space-y-2">
          <FieldTitle id="webhook-events-label" required>
            {t("webhooksEvents")}
          </FieldTitle>
          <ScrollArea className="max-h-44 rounded-md border">
            <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2">
              {availableEvents.map((eventType) => {
                const checked = selectedEvents.includes(eventType);
                const checkboxId = `webhook-event-${eventType}`;
                return (
                  <label
                    className="flex cursor-pointer items-center gap-2 text-xs"
                    htmlFor={checkboxId}
                    key={eventType}
                  >
                    <Checkbox
                      checked={checked}
                      id={checkboxId}
                      onCheckedChange={(value) => toggleEvent(eventType, value === true)}
                    />
                    <code className="font-mono text-[11px]">{eventType}</code>
                  </label>
                );
              })}
            </div>
          </ScrollArea>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="webhook-timeout">{t("webhooksTimeoutMs")}</Label>
            <Input
              id="webhook-timeout"
              max={30000}
              min={1000}
              onChange={(e) => setTimeoutMs(e.target.value)}
              type="number"
              value={timeoutMs}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="webhook-max-attempts">{t("webhooksMaxAttempts")}</Label>
            <Input
              id="webhook-max-attempts"
              max={10}
              min={1}
              onChange={(e) => setMaxAttempts(e.target.value)}
              type="number"
              value={maxAttempts}
            />
          </div>
        </div>
        <div className="flex items-center justify-between rounded-md border px-3 py-2">
          <Label htmlFor="webhook-enabled">{t("webhooksEnabled")}</Label>
          <Switch checked={enabled} id="webhook-enabled" onCheckedChange={setEnabled} />
        </div>
      </div>
    </FormDialog>
  );
}

function WebhookDeliveryDetailSheet({
  deliveryId,
  open,
  onOpenChange,
}: {
  deliveryId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const detailQuery = $api.useQuery(
    "get",
    "/api/webhooks/deliveries/{id}",
    { params: { path: { id: deliveryId ?? "" } } },
    { enabled: open && Boolean(deliveryId) },
  );
  const detail = detailQuery.data;

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{t("webhooksDeliveriesDetailTitle")}</SheetTitle>
          <SheetDescription>{t("webhooksDeliveriesDetailDescription")}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {detailQuery.isError ? (
            <QueryErrorAlert
              message={t("webhooksDeliveriesDetailLoadFailed")}
              onRetry={() => void detailQuery.refetch()}
            />
          ) : null}
          {detailQuery.isPending ? (
            <p className="text-sm text-muted-foreground">{t("loadingDetails")}</p>
          ) : null}
          {detail ? (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2 rounded-md border p-3">
                <div>
                  <span className="text-muted-foreground">
                    {t("webhooksDeliveriesEventType")}:{" "}
                  </span>
                  <code className="font-mono">{detail.eventType}</code>
                </div>
                <div>
                  <span className="text-muted-foreground">{t("webhooksDeliveriesStatus")}: </span>
                  <DictBadge variant={DELIVERY_STATUS_BADGE[detail.status].variant}>
                    {t(DELIVERY_STATUS_BADGE[detail.status].labelKey as "webhooksStatusPending")}
                  </DictBadge>
                </div>
                <div>
                  <span className="text-muted-foreground">
                    {t("webhooksDeliveriesHttpStatus")}:{" "}
                  </span>
                  <span className="font-mono">{detail.lastStatusCode ?? "-"}</span>
                </div>
                <div>
                  <span className="text-muted-foreground">{t("webhooksDeliveriesAttempts")}: </span>
                  <span className="font-mono">
                    {detail.attemptCount} / {detail.maxAttempts}
                  </span>
                </div>
                <div className="col-span-2 truncate">
                  <span className="text-muted-foreground">{t("webhooksUrl")}: </span>
                  <span className="font-mono">{detail.targetUrl}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-muted-foreground">
                    {t("webhooksDeliveriesCreatedAt")}:{" "}
                  </span>
                  <span>{formatDateTime(detail.createdAt)}</span>
                </div>
                {detail.replayedFromId ? (
                  <div className="col-span-2 text-muted-foreground">
                    {t("webhooksDeliveriesReplayedFrom", { id: detail.replayedFromId })}
                  </div>
                ) : null}
              </div>

              {detail.lastError ? (
                <div className="space-y-1">
                  <div className="font-medium">{t("webhooksDeliveriesError")}</div>
                  <pre className="rounded-md bg-destructive/10 p-3 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap text-destructive">
                    {detail.lastError}
                  </pre>
                </div>
              ) : null}

              <div className="space-y-1">
                <div className="font-medium">{t("webhooksDeliveriesPayload")}</div>
                <pre className="rounded-md bg-muted p-3 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap">
                  {JSON.stringify(detail.payload, null, 2)}
                </pre>
              </div>

              {detail.responseExcerpt ? (
                <div className="space-y-1">
                  <div className="font-medium">{t("webhooksDeliveriesResponseBody")}</div>
                  <pre className="rounded-md bg-muted p-3 font-mono text-[11px] wrap-anywhere whitespace-pre-wrap">
                    {detail.responseExcerpt}
                  </pre>
                </div>
              ) : null}
            </div>
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

function WebhooksPage() {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const rawSearch = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { search, query, tableState, updateSearch } = webhooksTableSearch.createControls(
    rawSearch,
    (update, replace) => {
      void navigate({ search: update, replace });
    },
  );
  const activeTab = search.tab ?? "subscriptions";

  const canCreate = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_CREATE);
  const canUpdate = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_DELETE);
  const canTest = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_TEST);
  const canReplay = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_REPLAY);

  const action = useApiAction();
  const confirm = useConfirmAction<WebhookConfirmAction>();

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
  const deliveriesQuery = $api.useQuery(
    "get",
    "/api/webhooks/deliveries",
    {
      params: {
        query: {
          page: query.page,
          pageSize: query.pageSize,
          subscriptionId: search.subscriptionId,
          eventType: search.eventType,
          status: search.status,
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

  const eventTypeFilterOptions: DataTableFacetedFilterOption[] = WEBHOOK_EVENT_TYPES.map((evt) => ({
    value: evt,
    label: evt,
  }));

  const subscriptionColumns: DataTableColumnDefList<WebhookSubscriptionItem> = [
    {
      accessorKey: "name",
      header: t("webhooksName"),
      enableSorting: false,
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          <div className="max-w-sm truncate font-mono text-[11px] text-muted-foreground">
            {row.original.url}
          </div>
        </div>
      ),
    },
    {
      id: "events",
      header: t("webhooksEvents"),
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1">
          <DictBadge variant="secondary">
            {t("webhooksEventsCount", { count: row.original.events.length })}
          </DictBadge>
          {row.original.events.slice(0, 2).map((evt) => (
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]" key={evt}>
              {evt}
            </code>
          ))}
        </div>
      ),
    },
    {
      accessorKey: "enabled",
      header: t("webhooksDeliveriesStatus"),
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.enabled ? "success" : "secondary"}>
          {row.original.enabled ? t("enabled") : t("webhooksDisabled")}
        </DictBadge>
      ),
    },
    {
      accessorKey: "secretPrefix",
      header: t("webhooksSecretPrefix"),
      enableSorting: false,
      cell: ({ row }) => (
        <code className="font-mono text-xs text-muted-foreground">
          {row.original.secretPrefix}…
        </code>
      ),
    },
    {
      accessorKey: "consecutiveFailures",
      header: t("webhooksConsecutiveFailures"),
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className={
            row.original.consecutiveFailures > 0
              ? "font-mono text-xs font-medium text-destructive"
              : "font-mono text-xs text-muted-foreground"
          }
        >
          {row.original.consecutiveFailures}
        </span>
      ),
    },
    createActionsColumn<WebhookSubscriptionItem>({
      header: t("actions"),
      maxInline: 2,
      actions: (row) => {
        const sub = row.original;
        return [
          {
            id: "test",
            label: t("webhooksSendTest"),
            hidden: !canTest || !sub.enabled,
            onSelect: () => {
              void action.run(
                (api) => api.POST("/api/webhooks/{id}/test", { params: { path: { id: sub.id } } }),
                {
                  fallbackError: t("webhooksSendTestFailed"),
                  invalidateKeys: INVALIDATE_SCOPES.webhooks,
                  onSuccess: (delivery) => {
                    if (delivery) toast.success(t("webhooksSendTestQueued", { id: delivery.id }));
                  },
                },
              );
            },
          },
          {
            id: "edit",
            label: t("edit"),
            hidden: !canUpdate,
            onSelect: () => {
              setEditTarget(sub);
              setModalOpen(true);
            },
          },
          {
            id: "rotate-secret",
            label: t("webhooksRotateSecret"),
            hidden: !canUpdate,
            onSelect: () => confirm.request({ kind: "rotate", subscription: sub }),
          },
          {
            id: "deliveries",
            label: t("webhooksTabDeliveries"),
            onSelect: () =>
              updateSearch({
                tab: "deliveries",
                subscriptionId: sub.id,
                keyword: undefined,
                page: 1,
              }),
          },
          {
            id: "delete",
            label: t("delete"),
            hidden: !canDelete,
            destructive: true,
            onSelect: () => confirm.request({ kind: "delete", subscription: sub }),
          },
        ];
      },
    }),
  ];

  const deliveryColumns: DataTableColumnDefList<WebhookDeliveryItem> = [
    {
      accessorKey: "createdAt",
      header: t("webhooksDeliveriesCreatedAt"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesCreatedAt") },
      cell: ({ row }) => (
        <span className="text-xs whitespace-nowrap text-muted-foreground">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      id: "subscriptionId",
      accessorKey: "subscriptionName",
      header: t("webhooksDeliveriesSubscription"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesSubscription") },
      cell: ({ row }) => (
        <span className="text-xs font-medium">
          {row.original.subscriptionName ?? `#${row.original.subscriptionId}`}
        </span>
      ),
    },
    {
      accessorKey: "eventType",
      header: t("webhooksDeliveriesEventType"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesEventType") },
      cell: ({ row }) => (
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
          {row.original.eventType}
        </code>
      ),
    },
    {
      accessorKey: "status",
      header: t("webhooksDeliveriesStatus"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesStatus") },
      cell: ({ row }) => {
        const meta = DELIVERY_STATUS_BADGE[row.original.status];
        return (
          <DictBadge variant={meta.variant}>
            {t(meta.labelKey as "webhooksStatusPending")}
          </DictBadge>
        );
      },
    },
    {
      accessorKey: "lastStatusCode",
      header: t("webhooksDeliveriesHttpStatus"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesHttpStatus") },
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.lastStatusCode ?? "-"}
        </span>
      ),
    },
    {
      id: "attempts",
      header: t("webhooksDeliveriesAttempts"),
      enableSorting: false,
      meta: { label: t("webhooksDeliveriesAttempts") },
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {row.original.attemptCount} / {row.original.maxAttempts}
        </span>
      ),
    },
    createActionsColumn<WebhookDeliveryItem>({
      header: t("actions"),
      maxInline: 2,
      actions: (row) => {
        const delivery = row.original;
        const canReplayRow =
          canReplay && (delivery.status === "failed" || delivery.status === "dead_letter");
        return [
          {
            id: "detail",
            label: t("viewDetails"),
            onSelect: () => {
              setDetailDeliveryId(delivery.id);
              setDetailOpen(true);
            },
          },
          {
            id: "replay",
            label: t("webhooksDeliveriesReplay"),
            hidden: !canReplayRow,
            onSelect: () => {
              void action.run(
                (api) =>
                  api.POST("/api/webhooks/deliveries/{id}/replay", {
                    params: { path: { id: delivery.id } },
                  }),
                {
                  fallbackError: t("webhooksDeliveriesReplayFailed"),
                  invalidateKeys: INVALIDATE_SCOPES.webhooks,
                  onSuccess: (replayed) => {
                    if (replayed) {
                      toast.success(t("webhooksDeliveriesReplayed", { id: replayed.id }));
                    }
                  },
                },
              );
            },
          },
        ];
      },
    }),
  ];

  const copySecret = async () => {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      toast.success(t("webhooksSecretCopied"));
    } catch {
      toast.error(t("stackCopyFailed"));
    }
  };

  return (
    <AdminPage
      actions={
        canCreate ? (
          <Can permission={PERMISSIONS.SYSTEM_WEBHOOK_CREATE}>
            <Button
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
        ) : undefined
      }
      description={t("webhooksDescription")}
      title={t("webhooksTitle")}
    >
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
              eventType: next === "deliveries" ? search.eventType : undefined,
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
          <ServerDataTable
            columns={deliveryColumns}
            data={deliveriesQuery.data?.items}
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
                  options={eventTypeFilterOptions}
                  selectionMode="single"
                  showCounts={false}
                  title={t("webhooksDeliveriesEventType")}
                />
              </>
            }
            getRowId={(row) => row.id}
            isError={deliveriesQuery.isError}
            loading={deliveriesQuery.isPending}
            onRetry={() => void deliveriesQuery.refetch()}
            preferenceKey="/system/webhooks#deliveries"
            tableState={tableState}
            total={deliveriesQuery.data?.total}
          />
        </TabsContent>
      </Tabs>

      {modalOpen ? (
        <WebhookSubscriptionModal
          availableEvents={eventsQuery.data?.events ?? []}
          onCreatedSecret={setRevealedSecret}
          onOpenChange={setModalOpen}
          open={modalOpen}
          target={editTarget}
        />
      ) : null}

      <Dialog
        onOpenChange={(open) => {
          if (!open) setRevealedSecret(null);
        }}
        open={Boolean(revealedSecret)}
      >
        <DialogContent className="flex max-h-dvh flex-col sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("webhooksSecretDialogTitle")}</DialogTitle>
            <DialogDescription>{t("webhooksSecretDialogDescription")}</DialogDescription>
          </DialogHeader>
          <ScrollArea className="min-h-0">
            <code className="block rounded-md bg-muted p-3 font-mono text-xs break-all select-all">
              {revealedSecret}
            </code>
          </ScrollArea>
          <DialogFooter>
            <Button onClick={() => void copySecret()} type="button" variant="outline">
              {t("webhooksCopySecret")}
            </Button>
            <Button onClick={() => setRevealedSecret(null)} type="button">
              {t("webhooksClose")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WebhookDeliveryDetailSheet
        deliveryId={detailDeliveryId}
        onOpenChange={setDetailOpen}
        open={detailOpen}
      />

      <ConfirmActionDialog
        confirmText={(item) => (item.kind === "delete" ? t("delete") : t("webhooksRotateSecret"))}
        controller={confirm}
        description={(item) =>
          item.kind === "delete"
            ? t("webhooksConfirmDelete", { name: item.subscription.name })
            : t("webhooksRotateSecretConfirm", { name: item.subscription.name })
        }
        onConfirm={(item, run) => {
          if (item.kind === "delete") {
            return run(
              (api) =>
                api.DELETE("/api/webhooks/{id}", {
                  params: { path: { id: item.subscription.id } },
                }),
              {
                fallbackError: t("webhooksDeleteFailed"),
                successMessage: t("webhooksDeleted", { name: item.subscription.name }),
                invalidateKeys: INVALIDATE_SCOPES.webhooks,
              },
            );
          }
          return run(
            (api) =>
              api.POST("/api/webhooks/{id}/rotate-secret", {
                params: { path: { id: item.subscription.id } },
              }),
            {
              fallbackError: t("webhooksRotateSecretFailed"),
              successMessage: t("webhooksRotateSecretSucceeded", { name: item.subscription.name }),
              invalidateKeys: INVALIDATE_SCOPES.webhooks,
              onSuccess: (rotated) => {
                if (rotated?.signingSecret && rotated.signingSecret !== REDACTED_VALUE) {
                  setRevealedSecret(rotated.signingSecret);
                }
              },
            },
          );
        }}
        title={(item) =>
          item.kind === "delete" ? t("confirmDeletion") : t("webhooksRotateSecret")
        }
        variant={(item) => (item.kind === "delete" ? "destructive" : "default")}
      />
    </AdminPage>
  );
}
