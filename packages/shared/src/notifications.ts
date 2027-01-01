export const MAX_NOTIFICATION_REPLAY_BATCH = 500;

export const NOTIFICATION_SEVERITIES = ["info", "warning", "error", "critical"] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  "pending",
  "deferred",
  "delivering",
  "delivered",
  "failed",
  "dead_letter",
  "cancelled",
  "skipped_preference",
  "skipped_quiet_hours",
  "skipped_degraded",
  "skipped_no_destination",
] as const;

export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export const QUEUED_NOTIFICATION_DELIVERY_STATUSES = [
  "pending",
  "deferred",
  "failed",
] as const satisfies readonly NotificationDeliveryStatus[];

export const TERMINAL_NOTIFICATION_DELIVERY_STATUSES = [
  "delivered",
  "dead_letter",
  "cancelled",
  "skipped_preference",
  "skipped_quiet_hours",
  "skipped_degraded",
  "skipped_no_destination",
] as const satisfies readonly NotificationDeliveryStatus[];

export const NOTIFICATION_DELIVERY_ERROR_CODES = {
  TRANSPORT_REJECTED: "transport_rejected",
  OUTCOME_UNKNOWN: "outcome_unknown",
  PREPARATION_FAILED: "preparation_failed",
} as const;

export type NotificationDeliveryErrorCode =
  (typeof NOTIFICATION_DELIVERY_ERROR_CODES)[keyof typeof NOTIFICATION_DELIVERY_ERROR_CODES];
