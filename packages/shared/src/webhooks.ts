import { AGENT_JOB_EVENT } from "./schemas/jobs";
export const WEBHOOK_EVENT_TYPES = [
  AGENT_JOB_EVENT,
  "user.created",
  "user.updated",
  "user.status_changed",
  "user.deleted",
  "role.created",
  "role.updated",
  "role.deleted",
  "department.created",
  "department.updated",
  "department.deleted",
  "notice.published",
  "webhook.test",
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

export const WEBHOOK_SUBSCRIBABLE_EVENT_TYPES = WEBHOOK_EVENT_TYPES.filter(
  (event): event is Exclude<WebhookEventType, "webhook.test"> => event !== "webhook.test",
);

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivering",
  "succeeded",
  "failed",
  "dead_letter",
] as const;

export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

export const WEBHOOK_HEADERS = {
  EVENT: "x-webhook-event",
  DELIVERY_ID: "x-webhook-delivery-id",
  TIMESTAMP: "x-webhook-timestamp",
  SIGNATURE: "x-webhook-signature",
} as const;
