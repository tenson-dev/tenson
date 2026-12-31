import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { type Database, type FieldCryptoKeyRing, schema } from "@tenson/db";
import { redactSensitiveText, WEBHOOK_HEADERS } from "@tenson/shared";
import { Worker } from "bullmq";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { truncateText } from "../../lib/async-utils";
import {
  createBullMQConnectionOptions,
  type ManagedWorkerHandle,
  wrapManagedWorker,
} from "../../lib/infra/bullmq";
import { logger } from "../../lib/infra/observability";
import type { CoreDomainEventBus } from "../domain-events/core";
import type { SettingsReader } from "../settings/reader";
import { alertIfUnhealthy } from "./health";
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
const DEFAULT_DELIVERING_GRACE_MS = 30_000;
const PENDING_SWEEP_BATCH_SIZE = 50;

export interface WebhookWorkerHandle extends ManagedWorkerHandle<WebhookDeliveryQueuePayload> {
  recoverPendingDeliveries: () => Promise<number>;
}

export interface CreateWebhookWorkerDeps {
  readonly db: Database;
  readonly settings: SettingsReader;
  readonly domainEventBus: CoreDomainEventBus;
  readonly redis: Redis;
  readonly fieldCryptoKeyRing: FieldCryptoKeyRing;
  readonly queue: WebhookDeliveriesQueueHandle;
  readonly queueName: string;
  readonly prefix: string;
  readonly concurrency?: number;
  readonly retryBaseDelayMs?: number;
  readonly pendingSweepIntervalMs?: number;
  readonly pendingStaleMs?: number;
  readonly deliveringStaleMs?: number;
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
    deliveringStaleMs,
    urlValidation,
    fetchImpl,
  } = deps;

  const deliveries = schema.sysWebhookDeliveries;
  const subscriptions = schema.sysWebhookSubscriptions;

  async function finishDelivery(
    delivery: typeof deliveries.$inferSelect,
    status: "succeeded" | "dead_letter",
    result: Pick<
      typeof deliveries.$inferInsert,
      "lastError" | "lastStatusCode" | "durationMs" | "responseExcerpt"
    >,
  ) {
    const now = new Date();
    const changed = await db.transaction(async (tx) => {
      const [transition] = await tx
        .update(deliveries)
        .set({
          ...result,
          status,
          nextRetryAt: null,
          updatedAt: now,
          deliveredAt: status === "succeeded" ? now : null,
        })
        .where(
          and(
            eq(deliveries.id, delivery.id),
            inArray(deliveries.status, ["pending", "delivering", "failed"]),
          ),
        )
        .returning({ id: deliveries.id });
      if (!transition || delivery.eventType === "webhook.test") return;
      // Commit the terminal transition and its counter together, even for a disabled target.
      const [updated] = await tx
        .update(subscriptions)
        .set({
          consecutiveFailures:
            status === "succeeded" ? 0 : sql`${subscriptions.consecutiveFailures} + 1`,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, delivery.subscriptionId))
        .returning({ id: subscriptions.id, name: subscriptions.name });
      return updated;
    });
    if (changed && status === "dead_letter") {
      try {
        await alertIfUnhealthy(deps, changed);
      } catch (err) {
        logger.error(
          { scope: "webhooks:health", subscriptionId: changed.id, err },
          "Webhook health alert failed",
        );
      }
    }
  }

  async function recoverPendingDeliveries(): Promise<number> {
    const now = Date.now();
    const cutoff = new Date(now - pendingStaleMs);
    const pendingRows = await db
      .select({
        id: deliveries.id,
        maxAttempts: deliveries.maxAttempts,
      })
      .from(deliveries)
      .where(and(eq(deliveries.status, "pending"), lte(deliveries.createdAt, cutoff)))
      .orderBy(asc(deliveries.createdAt))
      .limit(PENDING_SWEEP_BATCH_SIZE);

    let recovered = 0;
    for (const row of pendingRows) {
      await queue.enqueue({ deliveryId: row.id }, { attempts: row.maxAttempts, retryBaseDelayMs });
      recovered += 1;
    }

    // Reconcile orphaned `delivering` rows whose worker crashed or failed to persist
    // the terminal DB transition (including after the final BullMQ attempt).
    const minDeliveringStaleMs = deliveringStaleMs ?? DEFAULT_DELIVERING_GRACE_MS;
    const deliveringCutoff = new Date(now - minDeliveringStaleMs);
    const staleDelivering = await db
      .select({
        delivery: deliveries,
        timeoutMs: subscriptions.timeoutMs,
      })
      .from(deliveries)
      .leftJoin(subscriptions, eq(subscriptions.id, deliveries.subscriptionId))
      .where(and(eq(deliveries.status, "delivering"), lte(deliveries.updatedAt, deliveringCutoff)))
      .orderBy(asc(deliveries.updatedAt))
      .limit(PENDING_SWEEP_BATCH_SIZE);

    const bullQueue = queue.getQueue();
    for (const { delivery, timeoutMs } of staleDelivering) {
      const leaseMs =
        deliveringStaleMs ?? Math.max(DEFAULT_DELIVERING_GRACE_MS, (timeoutMs ?? 10_000) + 30_000);
      if (now - delivery.updatedAt.getTime() < leaseMs) continue;

      const existingJob = await bullQueue.getJob(`webhook-delivery-${delivery.id}`);
      if (existingJob) {
        const state = await existingJob.getState();
        if (state === "active" || state === "waiting" || state === "delayed") continue;
      }

      if (delivery.attemptCount >= delivery.maxAttempts) {
        await finishDelivery(delivery, "dead_letter", {
          lastError:
            delivery.lastError ??
            "Delivery state lost before completion; marked dead_letter after lease expiry",
          lastStatusCode: delivery.lastStatusCode,
          durationMs: delivery.durationMs,
          responseExcerpt: delivery.responseExcerpt,
        });
        recovered += 1;
        continue;
      }

      const [reset] = await db
        .update(deliveries)
        .set({
          status: "failed",
          lastError: "Delivery interrupted before completion; requeued after lease expiry",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(deliveries.id, delivery.id),
            eq(deliveries.status, "delivering"),
            eq(deliveries.attemptCount, delivery.attemptCount),
          ),
        )
        .returning({ id: deliveries.id });
      if (!reset) continue;

      await queue.enqueue(
        { deliveryId: delivery.id },
        { attempts: Math.max(1, delivery.maxAttempts - delivery.attemptCount), retryBaseDelayMs },
      );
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
        await finishDelivery(delivery, "dead_letter", {
          lastError: subscription
            ? "Webhook subscription is disabled"
            : "Webhook subscription no longer exists",
        });
        return;
      }

      const attemptNumber = delivery.attemptCount + 1;
      const maxAttempts = delivery.maxAttempts;
      const [attempt] = await db
        .update(deliveries)
        .set({ status: "delivering", attemptCount: attemptNumber, updatedAt: new Date() })
        .where(
          and(
            eq(deliveries.id, deliveryId),
            eq(deliveries.status, delivery.status),
            eq(deliveries.attemptCount, delivery.attemptCount),
          ),
        )
        .returning({ id: deliveries.id });
      if (!attempt) return;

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
          "user-agent": "Tenson-Webhook/1.0",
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
      const result = {
        lastStatusCode: statusCode,
        lastError: failureMessage,
        responseExcerpt,
        durationMs,
      };
      if (failureMessage === null || attemptNumber >= maxAttempts) {
        await finishDelivery(
          delivery,
          failureMessage === null ? "succeeded" : "dead_letter",
          result,
        );
        return;
      }
      const now = new Date();
      await db
        .update(deliveries)
        .set({
          ...result,
          status: "failed",
          nextRetryAt: new Date(now.getTime() + retryBaseDelayMs * 2 ** (attemptNumber - 1)),
          updatedAt: now,
        })
        .where(
          and(
            eq(deliveries.id, deliveryId),
            eq(deliveries.status, "delivering"),
            eq(deliveries.attemptCount, attemptNumber),
          ),
        );
      throw new Error(failureMessage);
    },
    {
      connection: createBullMQConnectionOptions(redis),
      prefix,
      concurrency,
    },
  );

  const managed = wrapManagedWorker(worker, { logTag: "webhooks:worker", queueName });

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
      await managed.waitUntilReady();
      void recoverPendingDeliveries().catch((err) => {
        logger.error({ scope: "webhooks:worker", err }, "Initial pending webhook sweep failed");
      });
    },
    close: async () => {
      clearInterval(sweepTimer);
      await managed.close();
    },
  };
}
