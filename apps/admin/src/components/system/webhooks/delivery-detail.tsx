import { DictBadge } from "@tenson/ui/blocks/dict-badge";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@tenson/ui/components/sheet";
import { useTranslations } from "use-intl";

import { $api } from "../../../lib/api/client";
import { useAdminDateTime } from "../../../lib/i18n/date";
import { QueryErrorAlert } from "../../feedback/query-error-alert";
import { DELIVERY_STATUS_BADGE } from "./delivery-status";

export function WebhookDeliveryDetailSheet({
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
