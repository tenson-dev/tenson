import { randomUUID } from "node:crypto";

import { type Database, type FieldCryptoKeyRing, matchesKeyword, schema } from "@tenson/db";
import { isReplayableWebhookDeliveryStatus } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { and, desc, eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import { createApiTranslator } from "../../lib/http/i18n";
import { logger } from "../../lib/infra/observability";
import { recordCommittedAuditDiff } from "../../middlewares/audit";
import type { DomainEventRegistry } from "../domain-events";
import type { SettingsReader } from "../settings/reader";
import { loadHealth } from "./health";
import type { WebhookDeliveriesQueueHandle } from "./queue";
import { deliveryWhere, prepareBatchReplay } from "./replay";
import type {
  batchReplayBodySchema,
  createWebhookBodySchema,
  listWebhookDeliveriesQuerySchema,
  listWebhooksQuerySchema,
  updateWebhookBodySchema,
} from "./schema";
import { encryptWebhookSecret, generateWebhookSecret, maskWebhookSecret } from "./signing";
import { assertSafeWebhookUrl, type WebhookUrlValidationOptions } from "./ssrf";

const subscriptions = schema.sysWebhookSubscriptions;
const deliveries = schema.sysWebhookDeliveries;

function toSubscriptionDto(row: typeof subscriptions.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events: row.events,
    enabled: row.enabled,
    secretPrefix: row.secretPrefix,
    timeoutMs: row.timeoutMs,
    maxAttempts: row.maxAttempts,
    consecutiveFailures: row.consecutiveFailures,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toDeliveryItemDto(row: {
  id: string;
  subscriptionId: number;
  subscriptionName: string | null;
  eventType: string;
  eventId: string;
  targetUrl: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  lastStatusCode: number | null;
  lastError: string | null;
  durationMs: number | null;
  nextRetryAt: Date | null;
  deliveredAt: Date | null;
  replayedFromId: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    subscriptionName: row.subscriptionName,
    eventType: row.eventType,
    eventId: row.eventId,
    targetUrl: row.targetUrl,
    status: row.status as "pending" | "delivering" | "succeeded" | "failed" | "dead_letter",
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    durationMs: row.durationMs,
    nextRetryAt: row.nextRetryAt ? row.nextRetryAt.toISOString() : null,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    replayedFromId: row.replayedFromId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function createWebhooksService(options: {
  readonly db: Database;
  readonly registry: DomainEventRegistry;
  readonly settings: SettingsReader;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly queue: WebhookDeliveriesQueueHandle;
  readonly retryBaseDelayMs?: number;
  readonly urlValidation?: WebhookUrlValidationOptions;
}) {
  const { db, fieldCryptoKeyRing, queue, retryBaseDelayMs, urlValidation } = options;

  async function enqueueDeliveryRecord(input: {
    subscriptionId: number;
    targetUrl: string;
    eventType: string;
    eventId: string;
    payload: Record<string, unknown>;
    maxAttempts: number;
    replayedFromId?: string | null;
  }) {
    const id = randomUUID();
    const [inserted] = await db
      .insert(deliveries)
      .values({
        id,
        subscriptionId: input.subscriptionId,
        eventType: input.eventType,
        eventId: input.eventId,
        targetUrl: input.targetUrl,
        payload: input.payload,
        status: "pending",
        attemptCount: 0,
        maxAttempts: input.maxAttempts,
        replayedFromId: input.replayedFromId ?? null,
      })
      .returning();

    await enqueue(id, input.maxAttempts);
    return inserted!;
  }

  async function enqueue(id: string, maxAttempts: number) {
    try {
      await queue.enqueue({ deliveryId: id }, { attempts: maxAttempts, retryBaseDelayMs });
    } catch (error) {
      logger.error(
        { scope: "webhooks:service", deliveryId: id, err: error },
        "Failed to enqueue webhook delivery; row remains pending for outbox recovery",
      );
    }
  }

  function validateEvent(type: string, usage: "filter" | "subscription") {
    if (usage === "filter" && type === "webhook.test") return;
    const event = options.registry.get(type);
    if (!event || (usage === "subscription" && event.webhookSubscribable === false))
      throw DomainError.badRequest("errors.webhookInvalidEvent");
  }

  return {
    listEventCatalog(locale: Locale) {
      const t = createApiTranslator(locale);
      type MessageKey = Parameters<typeof t>[0];
      const translateOrFallback = (key: string, fallback: string) =>
        t.has(key as MessageKey) ? t(key as MessageKey) : fallback;
      const groups = Map.groupBy(
        options.registry.list().filter((event) => event.webhookSubscribable !== false),
        (event) => event.group,
      );
      return {
        groups: Array.from(groups, ([group, events]) => ({
          group,
          label: translateOrFallback(`domainEvents.groups.${group}`, group),
          events: events.map(({ type, labelKey, descriptionKey }) => ({
            type,
            labelKey,
            descriptionKey,
            label: translateOrFallback(labelKey, labelKey),
            description: translateOrFallback(descriptionKey, descriptionKey),
          })),
        })),
      };
    },

    async dispatch(eventType: string, data: unknown) {
      const matched = await db
        .select({
          id: subscriptions.id,
          url: subscriptions.url,
          maxAttempts: subscriptions.maxAttempts,
        })
        .from(subscriptions)
        .where(
          and(eq(subscriptions.enabled, true), sql`${eventType} = ANY(${subscriptions.events})`),
        );
      if (matched.length === 0) return;

      const eventId = randomUUID();
      const occurredAt = new Date().toISOString();
      const payload = { id: eventId, event: eventType, occurredAt, data };

      await Promise.all(
        matched.map((sub) =>
          enqueueDeliveryRecord({
            subscriptionId: sub.id,
            targetUrl: sub.url,
            eventType,
            eventId,
            payload,
            maxAttempts: sub.maxAttempts,
          }),
        ),
      );
    },

    async listSubscriptions(query: z.output<typeof listWebhooksQuerySchema>) {
      const whereClause = and(
        matchesKeyword(query.keyword, subscriptions.name, subscriptions.url),
        query.enabled !== undefined
          ? eq(subscriptions.enabled, query.enabled === "true")
          : undefined,
      );
      const [total, rows] = await Promise.all([
        db.$count(subscriptions, whereClause),
        db
          .select()
          .from(subscriptions)
          .where(whereClause)
          .orderBy(desc(subscriptions.id))
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize),
      ]);
      const health = await loadHealth(
        db,
        options.settings,
        rows.map((row) => row.id),
      );
      return {
        items: rows.map((row) => ({ ...toSubscriptionDto(row), ...health.get(row.id)! })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async createSubscription(input: z.output<typeof createWebhookBodySchema>, actorUserId: string) {
      for (const type of input.events) validateEvent(type, "subscription");
      const validatedUrl = await assertSafeWebhookUrl(input.url, urlValidation);
      const signingSecret = generateWebhookSecret();
      const secretPrefix = maskWebhookSecret(signingSecret);
      const uniqueEvents = Array.from(new Set(input.events));

      const created = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(subscriptions)
          .values({
            name: input.name.trim(),
            url: validatedUrl.toString(),
            events: uniqueEvents,
            enabled: input.enabled,
            secretEncrypted: "pending",
            secretPrefix,
            timeoutMs: input.timeoutMs,
            maxAttempts: input.maxAttempts,
            createdBy: actorUserId,
            updatedBy: actorUserId,
          })
          .returning();

        const encrypted = encryptWebhookSecret(signingSecret, inserted!.id, fieldCryptoKeyRing);
        const [updated] = await tx
          .update(subscriptions)
          .set({ secretEncrypted: encrypted })
          .where(eq(subscriptions.id, inserted!.id))
          .returning();
        return updated!;
      });

      const dto = toSubscriptionDto(created);
      await recordCommittedAuditDiff({ before: null, after: dto });
      return { ...dto, signingSecret };
    },

    async updateSubscription(
      id: number,
      input: z.output<typeof updateWebhookBodySchema>,
      actorUserId: string,
    ) {
      const [existing] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
      if (!existing) throw DomainError.notFound("errors.webhookNotFound");

      if (input.events) for (const type of input.events) validateEvent(type, "subscription");
      const trimmedUrl = input.url?.trim();
      const normalizedInputUrl = trimmedUrl
        ? (URL.parse(trimmedUrl)?.toString() ?? trimmedUrl)
        : undefined;
      const validatedUrl =
        trimmedUrl !== undefined && normalizedInputUrl !== existing.url
          ? await assertSafeWebhookUrl(trimmedUrl, urlValidation)
          : undefined;

      const [updated] = await db
        .update(subscriptions)
        .set({
          name: input.name?.trim(),
          url: validatedUrl?.toString(),
          events: input.events ? Array.from(new Set(input.events)) : undefined,
          enabled: input.enabled,
          timeoutMs: input.timeoutMs,
          maxAttempts: input.maxAttempts,
          updatedBy: actorUserId,
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.id, id))
        .returning();
      if (!updated) throw DomainError.notFound("errors.webhookNotFound");

      const before = toSubscriptionDto(existing);
      const after = toSubscriptionDto(updated);
      await recordCommittedAuditDiff({ before, after });
      return after;
    },

    async deleteSubscription(id: number) {
      const [deleted] = await db.delete(subscriptions).where(eq(subscriptions.id, id)).returning();
      if (!deleted) throw DomainError.notFound("errors.webhookNotFound");
      await recordCommittedAuditDiff({ before: toSubscriptionDto(deleted), after: null });
      return { deleted: true as const, id };
    },

    async rotateSecret(id: number, actorUserId: string) {
      const [existing] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
      if (!existing) throw DomainError.notFound("errors.webhookNotFound");

      const signingSecret = generateWebhookSecret();
      const secretPrefix = maskWebhookSecret(signingSecret);
      const secretEncrypted = encryptWebhookSecret(signingSecret, id, fieldCryptoKeyRing);

      await db
        .update(subscriptions)
        .set({ secretEncrypted, secretPrefix, updatedBy: actorUserId, updatedAt: new Date() })
        .where(eq(subscriptions.id, id));

      await recordCommittedAuditDiff({
        before: { id, secretPrefix: existing.secretPrefix },
        after: { id, secretPrefix, secretRotated: true },
      });
      return { id, secretPrefix, signingSecret };
    },

    async sendTestEvent(id: number, actorUserId: string) {
      const [sub] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
      if (!sub) throw DomainError.notFound("errors.webhookNotFound");
      if (!sub.enabled) throw DomainError.badRequest("errors.webhookSubscriptionDisabled");
      await assertSafeWebhookUrl(sub.url, urlValidation);

      const eventId = randomUUID();
      const payload = {
        id: eventId,
        event: "webhook.test",
        occurredAt: new Date().toISOString(),
        data: { subscriptionId: sub.id, triggeredBy: actorUserId },
      };
      const delivery = await enqueueDeliveryRecord({
        subscriptionId: sub.id,
        targetUrl: sub.url,
        eventType: "webhook.test",
        eventId,
        payload,
        maxAttempts: 1,
      });

      await recordCommittedAuditDiff({
        meta: { subscriptionId: sub.id, deliveryId: delivery.id, eventType: "webhook.test" },
      });
      return toDeliveryItemDto({ ...delivery, subscriptionName: sub.name });
    },

    async listDeliveries(query: z.output<typeof listWebhookDeliveriesQuerySchema>) {
      if (query.eventType) validateEvent(query.eventType, "filter");
      const whereClause = deliveryWhere(query);
      const [total, rows] = await Promise.all([
        db.$count(deliveries, whereClause),
        db
          .select({
            id: deliveries.id,
            subscriptionId: deliveries.subscriptionId,
            subscriptionName: subscriptions.name,
            eventType: deliveries.eventType,
            eventId: deliveries.eventId,
            targetUrl: deliveries.targetUrl,
            status: deliveries.status,
            attemptCount: deliveries.attemptCount,
            maxAttempts: deliveries.maxAttempts,
            lastStatusCode: deliveries.lastStatusCode,
            lastError: deliveries.lastError,
            durationMs: deliveries.durationMs,
            nextRetryAt: deliveries.nextRetryAt,
            deliveredAt: deliveries.deliveredAt,
            replayedFromId: deliveries.replayedFromId,
            createdAt: deliveries.createdAt,
            updatedAt: deliveries.updatedAt,
          })
          .from(deliveries)
          .leftJoin(subscriptions, eq(deliveries.subscriptionId, subscriptions.id))
          .where(whereClause)
          .orderBy(desc(deliveries.createdAt), desc(deliveries.id))
          .limit(query.pageSize)
          .offset((query.page - 1) * query.pageSize),
      ]);

      return {
        items: rows.map(toDeliveryItemDto),
        total,
        page: query.page,
        pageSize: query.pageSize,
      };
    },

    async getDeliveryById(id: string) {
      const [row] = await db
        .select({
          id: deliveries.id,
          subscriptionId: deliveries.subscriptionId,
          subscriptionName: subscriptions.name,
          eventType: deliveries.eventType,
          eventId: deliveries.eventId,
          targetUrl: deliveries.targetUrl,
          payload: deliveries.payload,
          status: deliveries.status,
          attemptCount: deliveries.attemptCount,
          maxAttempts: deliveries.maxAttempts,
          lastStatusCode: deliveries.lastStatusCode,
          lastError: deliveries.lastError,
          responseExcerpt: deliveries.responseExcerpt,
          durationMs: deliveries.durationMs,
          nextRetryAt: deliveries.nextRetryAt,
          deliveredAt: deliveries.deliveredAt,
          replayedFromId: deliveries.replayedFromId,
          createdAt: deliveries.createdAt,
          updatedAt: deliveries.updatedAt,
        })
        .from(deliveries)
        .leftJoin(subscriptions, eq(deliveries.subscriptionId, subscriptions.id))
        .where(eq(deliveries.id, id));
      if (!row) throw DomainError.notFound("errors.webhookDeliveryNotFound");

      return {
        ...toDeliveryItemDto(row),
        payload: row.payload,
        responseExcerpt: row.responseExcerpt,
      };
    },

    async batchReplay(input: z.output<typeof batchReplayBodySchema>) {
      if ("filters" in input && input.filters.eventType)
        validateEvent(input.filters.eventType, "filter");
      const { summary, jobs } = await prepareBatchReplay(db, input, urlValidation);
      await recordCommittedAuditDiff({ meta: { ...input, ...summary } });
      await Promise.all(jobs.map((job) => enqueue(job.id, job.maxAttempts)));
      return summary;
    },

    async replayDelivery(id: string) {
      const [original] = await db.select().from(deliveries).where(eq(deliveries.id, id));
      if (!original) throw DomainError.notFound("errors.webhookDeliveryNotFound");
      if (!isReplayableWebhookDeliveryStatus(original.status)) {
        throw DomainError.badRequest("errors.webhookReplayInvalidStatus");
      }

      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, original.subscriptionId));
      if (!sub) throw DomainError.notFound("errors.webhookNotFound");
      if (!sub.enabled) throw DomainError.badRequest("errors.webhookSubscriptionDisabled");
      await assertSafeWebhookUrl(sub.url, urlValidation);

      const replayed = await enqueueDeliveryRecord({
        subscriptionId: sub.id,
        targetUrl: sub.url,
        eventType: original.eventType,
        eventId: original.eventId,
        payload: original.payload,
        maxAttempts: sub.maxAttempts,
        replayedFromId: original.id,
      });

      await recordCommittedAuditDiff({
        meta: {
          replayedFromId: original.id,
          deliveryId: replayed.id,
          subscriptionId: sub.id,
          eventType: original.eventType,
        },
      });
      return toDeliveryItemDto({ ...replayed, subscriptionName: sub.name });
    },
  };
}

export type WebhooksService = ReturnType<typeof createWebhooksService>;
