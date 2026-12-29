import { PERMISSIONS } from "@tenson/shared";
import { createActionsColumn, type DataTableColumnDefList } from "@tenson/ui/blocks/data-table";
import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import { toast } from "@tenson/ui/components/toast";
import type { RefObject } from "react";
import { useTranslations } from "use-intl";

import { useApiAction } from "../../../lib/api/api-action";
import { INVALIDATE_SCOPES } from "../../../lib/api/query-keys";
import { useHasPermission } from "../../../lib/auth/authz";
import type { UseConfirmActionResult } from "../../../lib/hooks/confirm-action";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { useAdminFormat } from "../../../lib/i18n/format";
import type { ServerTableSelectionHandle } from "../../table/server-data-table";
import { DELIVERY_STATUS_BADGE, isReplayable } from "./delivery-status";
import { SubscriptionHealth } from "./subscription-health";
import type {
  EventGroups,
  WebhookConfirmAction,
  WebhookSubscriptionItem,
  WebhookDeliveryItem,
} from "./subscriptions";

export function useWebhookColumns({
  groups,
  registeredTypes,
  canReplay,
  selection,
  confirm,
  onEdit,
  onDeliveries,
  onDetail,
}: {
  groups: EventGroups | undefined;
  registeredTypes: ReadonlySet<string>;
  canReplay: boolean;
  selection: RefObject<ServerTableSelectionHandle | null>;
  confirm: UseConfirmActionResult<WebhookConfirmAction>;
  onEdit: (subscription: WebhookSubscriptionItem) => void;
  onDeliveries: (subscription: WebhookSubscriptionItem) => void;
  onDetail: (delivery: WebhookDeliveryItem) => void;
}) {
  const t = useTranslations("operations");
  const formatDateTime = useAdminDateTime();
  const { formatNumber } = useAdminFormat();
  const canUpdate = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_UPDATE);
  const canDelete = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_DELETE);
  const canTest = useHasPermission(PERMISSIONS.SYSTEM_WEBHOOK_TEST);
  const action = useApiAction();
  const subscriptionColumns: DataTableColumnDefList<WebhookSubscriptionItem> = [
    {
      accessorKey: "name",
      header: t("webhooksName"),
      size: 200,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="space-y-0.5">
          <div className="font-medium">{row.original.name}</div>
          <div className="max-w-xs truncate font-mono text-[11px] text-muted-foreground">
            {row.original.url}
          </div>
        </div>
      ),
    },
    {
      id: "events",
      header: t("webhooksEvents"),
      size: 210,
      enableSorting: false,
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1">
          <DictBadge variant="secondary">
            {t("webhooksEventsCount", { count: row.original.events.length })}
          </DictBadge>
          {groups && row.original.events.some((type) => !registeredTypes.has(type)) && (
            <DictBadge variant="warning">{t("webhooksUnregistered")}</DictBadge>
          )}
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
      size: 104,
      enableSorting: false,
      cell: ({ row }) => (
        <DictBadge variant={row.original.enabled ? "success" : "secondary"}>
          {row.original.enabled ? t("enabled") : t("webhooksDisabled")}
        </DictBadge>
      ),
    },
    {
      accessorKey: "healthStatus",
      header: t("webhooksHealth"),
      size: 112,
      enableSorting: false,
      cell: ({ row }) => <SubscriptionHealth status={row.original.healthStatus} />,
    },
    {
      accessorKey: "deadLetterCount24h",
      header: t("webhooksDeadLetters24h"),
      size: 200,
      enableSorting: false,
      cell: ({ row }) => formatNumber(row.original.deadLetterCount24h),
    },
    {
      accessorKey: "secretPrefix",
      header: t("webhooksSecretPrefix"),
      size: 152,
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
      size: 168,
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
      rowLabel: ({ original }) => `${original.name} (#${original.id})`,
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
            disabled: !groups,
            onSelect: () => onEdit(sub),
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
            onSelect: () => onDeliveries(sub),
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
      rowLabel: ({ original }) => `${original.eventType} (#${original.id})`,
      header: t("actions"),
      maxInline: 2,
      actions: (row) => {
        const delivery = row.original;
        const canReplayRow = canReplay && isReplayable(delivery.status);
        return [
          {
            id: "detail",
            label: t("viewDetails"),
            onSelect: () => onDetail(delivery),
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
                      selection.current?.removeRow(delivery.id);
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

  return { subscriptionColumns, deliveryColumns };
}
