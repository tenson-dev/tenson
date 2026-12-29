import { z } from "@hono/zod-openapi";
import { REPLAYABLE_WEBHOOK_DELIVERY_STATUSES, WEBHOOK_DELIVERY_STATUSES } from "@tenson/shared";

import { paginationQueryFields } from "../../lib/http/list-query";

const eventType = z.string().min(1);
export const webhookIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const webhookDeliveryIdParamSchema = z.object({
  id: z.string().min(1),
});

export const webhookSubscriptionItemSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    url: z.string(),
    events: z.array(z.string()),
    enabled: z.boolean(),
    secretPrefix: z.string(),
    timeoutMs: z.number().int(),
    maxAttempts: z.number().int(),
    consecutiveFailures: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("WebhookSubscriptionItem");

export const webhookSubscriptionWithSecretSchema = webhookSubscriptionItemSchema
  .extend({
    signingSecret: z.string(),
  })
  .openapi("WebhookSubscriptionWithSecret");

export const createWebhookBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100),
    url: z.url().max(500),
    events: z.array(eventType).min(1).max(50),
    enabled: z.boolean().default(true),
    timeoutMs: z.number().int().min(1000).max(30000).default(10000),
    maxAttempts: z.number().int().min(1).max(10).default(5),
  })
  .openapi("CreateWebhookRequest");

export const updateWebhookBodySchema = z
  .strictObject({
    name: z.string().trim().min(1).max(100).optional(),
    url: z.url().max(500).optional(),
    events: z.array(eventType).min(1).max(50).optional(),
    enabled: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(30000).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
  })
  .refine((data) => Object.keys(data).length > 0)
  .openapi("UpdateWebhookRequest");

export const listWebhooksQuerySchema = z.object({
  ...paginationQueryFields(),
  keyword: z.string().trim().max(100).optional(),
  enabled: z.enum(["true", "false"]).optional(),
});

export const listWebhooksResponseSchema = z
  .object({
    items: z.array(
      webhookSubscriptionItemSchema
        .extend({
          healthStatus: z.enum(["healthy", "degraded", "unhealthy"]),
          deadLetterCount24h: z.int().nonnegative(),
        })
        .openapi("WebhookSubscriptionHealth"),
    ),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("ListWebhooksResponse");

export const rotateWebhookSecretResponseSchema = z
  .object({
    id: z.number().int(),
    secretPrefix: z.string(),
    signingSecret: z.string(),
  })
  .openapi("RotateWebhookSecretResponse");

export const webhookDeliveryItemSchema = z
  .object({
    id: z.string(),
    subscriptionId: z.number().int(),
    subscriptionName: z.string().nullable(),
    eventType: z.string(),
    eventId: z.string(),
    targetUrl: z.string(),
    status: z.enum(WEBHOOK_DELIVERY_STATUSES),
    attemptCount: z.number().int(),
    maxAttempts: z.number().int(),
    lastStatusCode: z.number().int().nullable(),
    lastError: z.string().nullable(),
    durationMs: z.number().int().nullable(),
    nextRetryAt: z.iso.datetime().nullable(),
    deliveredAt: z.iso.datetime().nullable(),
    replayedFromId: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("WebhookDeliveryItem");

export const webhookDeliveryDetailSchema = webhookDeliveryItemSchema
  .extend({
    payload: z.record(z.string(), z.unknown()),
    responseExcerpt: z.string().nullable(),
  })
  .openapi("WebhookDeliveryDetail");

const deliveryFilters = {
  eventType: eventType.optional(),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
  createdTo: z.iso.datetime({ offset: true }).optional(),
};

function orderedDates({ createdFrom, createdTo }: { createdFrom?: string; createdTo?: string }) {
  return !createdFrom || !createdTo || Date.parse(createdFrom) <= Date.parse(createdTo);
}

export const listWebhookDeliveriesQuerySchema = z
  .object({
    ...paginationQueryFields(),
    ...deliveryFilters,
    subscriptionId: z.coerce.number().int().positive().optional(),
    status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional(),
  })
  .refine(orderedDates);

export const MAX_REPLAY_BATCH = 500;
const replayOptions = {
  dryRun: z
    .boolean()
    .default(false)
    .describe("Preview without writing deliveries. enqueued is zero during preview."),
  excludeAlreadyReplayed: z.boolean().default(true),
};
export const batchReplayBodySchema = z
  .union([
    z.strictObject({
      ...replayOptions,
      deliveryIds: z.array(z.string().min(1)).min(1).max(MAX_REPLAY_BATCH),
    }),
    z.strictObject({
      ...replayOptions,
      filters: z
        .strictObject({
          ...deliveryFilters,
          subscriptionId: z.int().positive().optional(),
          status: z.enum(REPLAYABLE_WEBHOOK_DELIVERY_STATUSES).default("dead_letter"),
        })
        .refine(orderedDates),
    }),
  ])
  .openapi("WebhookBatchReplayRequest");
const count = z.int().nonnegative();
export const batchReplayResponseSchema = z
  .object({
    matched: count,
    enqueued: count,
    skippedDisabled: count,
    skippedAlreadyReplayed: count,
  })
  .openapi("WebhookBatchReplayResponse");

export const listWebhookDeliveriesResponseSchema = z
  .object({
    items: z.array(webhookDeliveryItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("ListWebhookDeliveriesResponse");

export const webhookEventCatalogResponseSchema = z
  .object({
    groups: z.array(
      z.object({
        group: z.string(),
        label: z.string(),
        events: z.array(
          z.object({
            type: z.string(),
            labelKey: z.string(),
            descriptionKey: z.string(),
            label: z.string(),
            description: z.string(),
          }),
        ),
      }),
    ),
  })
  .openapi("WebhookEventCatalogResponse");
