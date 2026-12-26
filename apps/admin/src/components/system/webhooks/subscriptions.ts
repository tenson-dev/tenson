import type { ApiComponents } from "@tenson/api-client";

export type WebhookSubscriptionItem = ApiComponents["schemas"]["WebhookSubscriptionHealth"];

export type EventGroups = ApiComponents["schemas"]["WebhookEventCatalogResponse"]["groups"];

export type WebhookDeliveryItem = ApiComponents["schemas"]["WebhookDeliveryItem"];

export type WebhookConfirmAction =
  | { kind: "delete"; subscription: WebhookSubscriptionItem }
  | { kind: "rotate"; subscription: WebhookSubscriptionItem };
