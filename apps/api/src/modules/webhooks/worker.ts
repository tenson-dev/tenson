import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { type Database, type FieldCryptoKeyRing, schema } from "@workspace/db";
import { redactSensitiveText, WEBHOOK_HEADERS } from "@workspace/shared";
import { Worker } from "bullmq";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { truncateText } from "../../lib/async-utils";
import { createBullMQConnectionOptions } from "../../lib/bullmq";
import { logger } from "../../lib/observability";
import type { WebhookDeliveriesQueueHandle, WebhookDeliveryQueuePayload } from "./queue";
import { decryptWebhookSecret, signWebhookPayload } from "./signing";
import {
  resolveSafeWebhookTarget,
  type ValidatedWebhookTarget,
  type WebhookUrlValidationOptions,
} from "./ssrf";

const MAX_RESPONSE_EXCERPT = 1_024;
const MAX_ERROR_LENGTH = 500;
const MAX_RESPONSE_READ_BYTES = 16_384;
const DEFAULT_PENDING_SWEEP_INTERVAL_MS = 15_000;
const DEFAULT_PENDING_STALE_MS = 15_000;
const PENDING_SWEEP_BATCH_SIZE = 50;

export interface WebhookWorkerHandle {
  readonly worker: Worker<WebhookDeliveryQueuePayload>;
  waitUntilReady: () => Promise<void>;
  recoverPendingDeliveries: () => Promise<number>;
  close: () => Promise<void>;
}

export interface CreateWebhookWorkerDeps {
  readonly db: Database;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly queue: WebhookDeliveriesQueueHandle;
  readonly queueName: string;
  readonly prefix: string;
  readonly concurrency?: number;
  readonly retryBaseDelayMs?: number;
  readonly pendingSweepIntervalMs?: number;
  readonly pendingStaleMs?: number;
  readonly urlValidation?: WebhookUrlValidationOptions;
  readonly fetchImpl?: typeof fetch;
}

/**
 * Posts directly to the SSRF-validated IP address while keeping the original `Host` header
 * and TLS SNI/certificate verification intact, and never following HTTP 3xx redirects.
 */
function postToPinnedTarget(options: {
  target: ValidatedWebhookTarget;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}): Promise<{ status: number; bodyText: string }> {
  const { target, headers, body, timeoutMs } = options;
  const isHttps = target.url.protocol === "https:";
  const requestFn = isHttps ? httpsRequest : httpRequest;
  const signal = AbortSignal.timeout(timeoutMs);

  return new Promise((resolve, reject) => {
    const req = requestFn(
      target.url,
      {
        method: "POST",
        headers: {
          ...headers,
          "content-length": String(Buffer.byteLength(body, "utf8")),
        },
        signal,
        lookup: (_hostname, lookupOpts, callback) => {
          if (typeof lookupOpts === "object" && lookupOpts?.all) {
            callback(null, [{ address: target.address, family: target.family }]);
            return;
          }
          callback(null, target.address, target.family);
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let collected = 0;
        res.on("data", (chunk: Buffer) => {
          if (collected < MAX_RESPONSE_READ_BYTES) {
            const slice = chunk.subarray(0, MAX_RESPONSE_READ_BYTES - collected);
            chunks.push(slice);
            collected += slice.byteLength;
          }
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

export function createWebhookDeliveriesWorker(deps: CreateWebhookWorkerDeps): WebhookWorkerHandle {
  const {
    db,
    redis,
    fieldCryptoKeyRing,
    queue,
    queueName,
    prefix,
    concurrency = 4,
    retryBaseDelayMs = 5_000,
    pendingSweepIntervalMs = DEFAULT_PENDING_SWEEP_INTERVAL_MS,
    pendingStaleMs = DEFAULT_PENDING_STALE_MS,
    urlValidation,
    fetchImpl,
  } = deps;

  async function recoverPendingDeliveries(): Promise<number> {
    const cutoff = new Date(Date.now() - pendingStaleMs);
    const pendingRows = await db
      .select({
        id: schema.sysWebhookDeliveries.id,
        maxAttempts: schema.sysWebhookDeliveries.maxAttempts,
      })
      .from(schema.sysWebhookDeliveries)
      .where(
        and(
          eq(schema.sysWebhookDeliveries.status, "pending"),
          lte(schema.sysWebhookDeliveries.createdAt, cutoff),
        ),
      )
      .orderBy(asc(schema.sysWebhookDeliveries.createdAt))
      .limit(PENDING_SWEEP_BATCH_SIZE);

    let recovered = 0;
    for (const row of pendingRows) {
      await queue.enqueue({ deliveryId: row.id }, { attempts: row.maxAttempts, retryBaseDelayMs });
      recovered += 1;
    }
    return recovered;
  }

  const worker = new Worker<WebhookDeliveryQueuePayload>(
    queueName,
    async (job) => {
      const { deliveryId } = job.data;
      const [delivery] = await db
        .select()
        .from(schema.sysWebhookDeliveries)
        .where(eq(schema.sysWebhookDeliveries.id, deliveryId));
      if (!delivery || delivery.status === "succeeded" || delivery.status === "dead_letter") {
        return;
      }

      const [subscription] = await db
        .select()
        .from(schema.sysWebhookSubscriptions)
        .where(eq(schema.sysWebhookSubscriptions.id, delivery.subscriptionId));
      if (!subscription || !subscription.enabled) {
        await db
          .update(schema.sysWebhookDeliveries)
          .set({
            status: "dead_letter",
            lastError: subscription
              ? "Webhook subscription is disabled"
              : "Webhook subscription no longer exists",
            nextRetryAt: null,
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
        const target = await resolveSafeWebhookTarget(delivery.targetUrl, urlValidation);

        const secret = decryptWebhookSecret(
          subscription.secretEncrypted,
          subscription.id,
          fieldCryptoKeyRing,
        );
        const rawBody = JSON.stringify(delivery.payload);
        const timestampSec = Math.floor(Date.now() / 1000);
        const signature = signWebhookPayload(secret, timestampSec, rawBody);
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "user-agent": "TanStack-Admin-Webhook/1.0",
          [WEBHOOK_HEADERS.EVENT]: delivery.eventType,
          [WEBHOOK_HEADERS.DELIVERY_ID]: delivery.id,
          [WEBHOOK_HEADERS.TIMESTAMP]: String(timestampSec),
          [WEBHOOK_HEADERS.SIGNATURE]: signature,
        };

        let bodyText = "";
        if (fetchImpl) {
          const response = await fetchImpl(target.url.toString(), {
            method: "POST",
            headers,
            body: rawBody,
            redirect: "manual",
            signal: AbortSignal.timeout(subscription.timeoutMs),
          });
          statusCode = response.status;
          bodyText = await response.text().catch(() => "");
        } else {
          const res = await postToPinnedTarget({
            target,
            headers,
            body: rawBody,
            timeoutMs: subscription.timeoutMs,
          });
          statusCode = res.status;
          bodyText = res.bodyText;
        }

        if (bodyText.length > 0) {
          responseExcerpt = truncateText(redactSensitiveText(bodyText), MAX_RESPONSE_EXCERPT).text;
        }

        if (statusCode >= 300 && statusCode < 400) {
          failureMessage = `Redirect responses (${statusCode}) are blocked for SSRF protection`;
        } else if (statusCode < 200 || statusCode >= 300) {
          failureMessage = `Target endpoint returned HTTP ${statusCode}`;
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

  const sweepTimer = setInterval(() => {
    void recoverPendingDeliveries().catch((err) => {
      logger.error({ scope: "webhooks:worker", err }, "Pending webhook outbox sweep failed");
    });
  }, pendingSweepIntervalMs);
  sweepTimer.unref();

  return {
    worker,
    recoverPendingDeliveries,
    waitUntilReady: async () => {
      await worker.waitUntilReady();
      void recoverPendingDeliveries().catch((err) => {
        logger.error({ scope: "webhooks:worker", err }, "Initial pending webhook sweep failed");
      });
    },
    close: async () => {
      clearInterval(sweepTimer);
      await worker.close();
    },
  };
}
