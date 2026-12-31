import { z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import { MAX_NOTIFICATION_REPLAY_BATCH, validationMessage } from "@tenson/shared";

import { paginationQueryFields } from "../../../lib/http/list-query";

const status = z.enum(schema.sysNotificationDeliveries.status.enumValues);
const key = z.string().trim().min(1);
const filters = {
  channel: key.optional(),
  topicKey: key.optional(),
  eventType: key.optional(),
  keyword: z.string().optional(),
  createdFrom: z.iso.datetime({ offset: true }).optional(),
  createdTo: z.iso
    .datetime({ offset: true })
    .openapi({ description: "Exclusive upper bound for the creation time" })
    .optional(),
};

function orderedDates({ createdFrom, createdTo }: { createdFrom?: string; createdTo?: string }) {
  return !createdFrom || !createdTo || Date.parse(createdFrom) <= Date.parse(createdTo);
}
const dateOrderError = {
  path: ["createdTo"],
  error: validationMessage("validation.dateRangeOrder"),
};

export const listQuery = z
  .object({ ...paginationQueryFields(), ...filters, status: status.optional() })
  .refine(orderedDates, dateOrderError);

const choice = z.object({ key: z.string(), label: z.string() });
const item = z
  .object({
    id: z.string(),
    channel: z.string(),
    topicKey: z.string(),
    eventType: z.string(),
    status,
    destinationMasked: z.string().nullable(),
    errorSummary: z.string().nullable(),
    attempts: z.int(),
    maxAttempts: z.int(),
    createdAt: z.iso.datetime(),
    nextAttemptAt: z.iso.datetime().nullable(),
    deliveredAt: z.iso.datetime().nullable(),
    replayedFromId: z.string().nullable(),
    replayable: z.boolean(),
  })
  .openapi("NotificationDeliveryItem");

export const listResponse = z
  .object({
    channels: z.array(choice),
    topics: z.array(choice.extend({ group: key })),
    eventTypes: z.array(z.string()),
    items: z.array(item),
    total: z.int().nonnegative(),
    page: z.int().positive(),
    pageSize: z.int().positive(),
  })
  .openapi("ListNotificationDeliveriesResponse");

export const deliveryId = z.object({ id: key });

const dryRun = z.boolean().default(false);
export const replayRequest = z
  .union([
    z.strictObject({ deliveryIds: z.array(key).min(1).max(MAX_NOTIFICATION_REPLAY_BATCH), dryRun }),
    z.strictObject({
      filters: z
        .strictObject({ ...filters, status: z.literal("dead_letter").optional() })
        .refine(orderedDates, dateOrderError),
      dryRun,
    }),
  ])
  .openapi("NotificationBatchReplayRequest");

export const replayResult = z
  .object({
    matched: z.int().nonnegative(),
    enqueued: z.int().nonnegative(),
    limit: z.int().positive(),
  })
  .openapi("NotificationBatchReplayResponse");
