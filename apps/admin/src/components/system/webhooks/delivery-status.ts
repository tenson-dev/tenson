import { isReplayableWebhookDeliveryStatus, type WebhookDeliveryStatus } from "@tenson/shared";
import type { DictBadgeVariant } from "@tenson/ui/blocks/dict-badge";

export function isReplayable(status: WebhookDeliveryStatus) {
  return isReplayableWebhookDeliveryStatus(status);
}

export const DELIVERY_STATUS_BADGE: Record<
  WebhookDeliveryStatus,
  { variant: DictBadgeVariant; labelKey: string }
> = {
  pending: { variant: "warning", labelKey: "webhooksStatusPending" },
  delivering: { variant: "info", labelKey: "webhooksStatusDelivering" },
  succeeded: { variant: "success", labelKey: "webhooksStatusSucceeded" },
  failed: { variant: "destructive", labelKey: "webhooksStatusFailed" },
  dead_letter: { variant: "destructive", labelKey: "webhooksStatusDeadLetter" },
};
