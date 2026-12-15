import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { redactSensitiveText, WEBHOOK_HEADERS } from "@workspace/shared";
import { Worker } from "bullmq";
import { eq, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { truncateText } from "../../lib/async-utils";
import { createBullMQConnectionOptions } from "../../lib/bullmq";
import { logger } from "../../lib/observability";
import type { WebhookDeliveryQueuePayload } from "./queue";
import { decryptWebhookSecret, signWebhookPayload } from "./signing";
import { assertSafeWebhookUrl, type WebhookUrlValidationOptions } from "./ssrf";

const MAX_RESPONSE_EXCERPT = 1_024;
const MAX_ERROR_LENGTH = 500;

export interface WebhookWorkerHandle {
  readonly worker: Worker<WebhookDeliveryQueuePayload>;
  waitUntilReady: () => Promise<void>;
  close: () => Promise<void>;
}

export interface CreateWebhookWorkerDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly queueName: string;
  readonly prefix: string;
  readonly concurrency?: number;
  readonly retryBaseDelayMs?: number;
  readonly urlValidation?: WebhookUrlValidationOptions;
  readonly fetchImpl?: typeof fetch;
}

export function createWebhookDeliveriesWorker(deps: CreateWebhookWorkerDeps): WebhookWorkerHandle {
  const {
    db,
    redis,
    fieldCryptoKeyRing,
    queueName,
    prefix,
    concurrency = 4,
    retryBaseDelayMs = 5_000,
    urlValidation,
    fetchImpl = fetch,
  } = deps;

  const worker = new Worker<WebhookDeliveryQueuePayload>(
    queueName,
    async (job) => {
      const { deliveryId } = job.data;
      const [delivery] = await db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, deliveryId));
      if (!delivery) return;

      const [subscription] = await db
        .select()
        .from(schema.sysWebhookSubscriptions)
        .where(eq(schema.sysWebhookSubscriptions.id, delivery.subscriptionId));
      if (!subscription) {
        await db
          .update(schema.sysWebhookDeliveries)
          .set({
            status: "dead_letter",
            lastError: "Webhook subscription no longer exists",
            updatedAt: new Date(),
          })
          .where(eq(schema.sysWebhookDeliveries.id, deliveryId));
        return;
      }

      const attemptNumber = delivery.attemptCount + 1;
      const maxAttempts = delivery.maxAttempts;
      await db
        .update(schema.sysWebhookDeliveries)
        .set({ status: "delivering", attemptCount: attemptNumber, updatedAt: new Date() })
        .where(eq(schema.sysWebhookDeliveries.id, deliveryId));

      const startedAt = Date.now();
      let statusCode: number | null = null;
      let responseExcerpt: string | null = null;
      let failureMessage: string | null = null;

      try {
        await assertSafeWebhookUrl(delivery.targetUrl, urlValidation);

        const secret = decryptWebhookSecret(
          subscription.secretEncrypted,
          subscription.id,
          fieldCryptoKeyRing,
        );
        const rawBody = JSON.stringify(delivery.payload);
        const timestampSec = Math.floor(Date.now() / 1000);
        const signature = signWebhookPayload(secret, timestampSec, rawBody);

        const response = await fetchImpl(delivery.targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "TanStack-Admin-Webhook/1.0",
            [WEBHOOK_HEADERS.EVENT]: delivery.eventType,
            [WEBHOOK_HEADERS.DELIVERY_ID]: delivery.id,
            [WEBHOOK_HEADERS.TIMESTAMP]: String(timestampSec),
            [WEBHOOK_HEADERS.SIGNATURE]: signature,
          },
          body: rawBody,
          redirect: "manual",
          signal: AbortSignal.timeout(subscription.timeoutMs),
        });

        statusCode = response.status;
        const bodyText = await response.text().catch(() => "");
        if (bodyText.length > 0) {
          responseExcerpt = truncateText(redactSensitiveText(bodyText), MAX_RESPONSE_EXCERPT).text;
        }

        if (response.status >= 300 && response.status < 400) {
          failureMessage = `Redirect responses (${response.status}) are blocked for SSRF protection`;
        } else if (response.status < 200 || response.status >= 300) {
          failureMessage = `Target endpoint returned HTTP ${response.status}`;
        }
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        failureMessage = truncateText(redactSensitiveText(rawMessage), MAX_ERROR_LENGTH).text;
      }

      const durationMs = Math.max(0, Date.now() - startedAt);
      const now = new Date();

      if (failureMessage === null) {
        await db.transaction(async (tx) => {
          await tx
            .update(schema.sysWebhookDeliveries)
            .set({
              status: "succeeded",
              lastStatusCode: statusCode,
              lastError: null,
              responseExcerpt,
              durationMs,
              nextRetryAt: null,
              deliveredAt: now,
              updatedAt: now,
            })
            .where(eq(schema.sysWebhookDeliveries.id, deliveryId));
          await tx
            .update(schema.sysWebhookSubscriptions)
            .set({ consecutiveFailures: 0, updatedAt: now })
            .where(eq(schema.sysWebhookSubscriptions.id, subscription.id));
        });
        return;
      }

      const isFinalAttempt = attemptNumber >= maxAttempts;
      const nextRetryAt = isFinalAttempt
        ? null
        : new Date(now.getTime() + retryBaseDelayMs * 2 ** (attemptNumber - 1));

      await db.transaction(async (tx) => {
        await tx
          .update(schema.sysWebhookDeliveries)
          .set({
            status: isFinalAttempt ? "dead_letter" : "failed",
            lastStatusCode: statusCode,
            lastError: failureMessage,
            responseExcerpt,
            durationMs,
            nextRetryAt,
            updatedAt: now,
          })
          .where(eq(schema.sysWebhookDeliveries.id, deliveryId));
        await tx
          .update(schema.sysWebhookSubscriptions)
          .set({
            consecutiveFailures: sql`${schema.sysWebhookSubscriptions.consecutiveFailures} + 1`,
            updatedAt: now,
          })
          .where(eq(schema.sysWebhookSubscriptions.id, subscription.id));
      });

      if (!isFinalAttempt) {
        throw new Error(failureMessage);
      }
    },
    {
      connection: createBullMQConnectionOptions(redis),
      prefix,
      concurrency,
    },
  );

  worker.on("error", (err) => {
    logger.error({ scope: "webhooks:worker", err }, "Webhook deliveries worker error");
  });

  return {
    worker,
    waitUntilReady: async () => {
      await worker.waitUntilReady();
    },
    close: () => worker.close(),
  };
}
