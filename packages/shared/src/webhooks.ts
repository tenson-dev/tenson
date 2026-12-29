export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivering",
  "succeeded",
  "failed",
  "dead_letter",
] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const REPLAYABLE_WEBHOOK_DELIVERY_STATUSES = ["failed", "dead_letter"] as const;

export type ReplayableWebhookDeliveryStatus = (typeof REPLAYABLE_WEBHOOK_DELIVERY_STATUSES)[number];

export function isReplayableWebhookDeliveryStatus(
  status: string,
): status is ReplayableWebhookDeliveryStatus {
  return status === "failed" || status === "dead_letter";
}

export const WEBHOOK_HEADERS = {
  EVENT: "x-webhook-event",
  DELIVERY_ID: "x-webhook-delivery-id",
  TIMESTAMP: "x-webhook-timestamp",
  SIGNATURE: "x-webhook-signature",
} as const;
