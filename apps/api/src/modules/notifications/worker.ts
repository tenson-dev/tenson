import { type Database, decryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import { Worker } from "bullmq";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { withTimeout } from "../../lib/async-utils";
import {
  createBullMQConnectionOptions,
  QUEUE_NAMES,
  wrapManagedWorker,
  BULLMQ_KEY_PREFIX,
} from "../../lib/infra/bullmq";
import type { NotificationRegistry, NotificationChannelAdapter } from "./registry";

export const RETRY_DELAY_MS = 1000;
export type NotificationJob = { deliveryId: string };

export function payloadContext(recordId: string) {
  return { table: "sys_notification_deliveries", column: "payload_encrypted", recordId };
}

export function startNotificationWorker({
  db,
  redis,
  fieldCryptoKeyRing,
  registry,
}: {
  db: Database;
  redis: Redis;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  registry: NotificationRegistry;
}) {
  const d = schema.sysNotificationDeliveries;
  const queueName = QUEUE_NAMES.NOTIFICATION_DELIVERIES;
  const worker = new Worker<NotificationJob>(
    queueName,
    async ({ data: { deliveryId } }) => {
      const [delivery] = await db
        .update(d)
        .set({
          status: "delivering",
          attempts: sql`${d.attempts} + 1`,
          updatedAt: new Date(),
          nextAttemptAt: null,
        })
        .where(and(eq(d.id, deliveryId), inArray(d.status, ["pending", "deferred", "failed"])))
        .returning();
      // A cancelled or already-claimed delivery cannot be sent, even if its job was active.
      if (!delivery) return;
      let result: Awaited<ReturnType<NotificationChannelAdapter["send"]>>;
      try {
        const adapter = registry.channels.get(delivery.channel)!;
        const payload = JSON.parse(
          decryptField(delivery.payloadEncrypted!, fieldCryptoKeyRing, payloadContext(deliveryId)),
        ) as Parameters<NotificationChannelAdapter["send"]>[0];
        result = await withTimeout(15_000, (signal) => adapter.send(payload, signal));
      } catch {
        // A provider exception can echo the entire private message. Never forward it to BullMQ.
        result = { delivered: false };
      }
      const now = new Date();
      const retry = !result.delivered && delivery.attempts < delivery.maxAttempts;
      const errorSummary = "Notification transport did not accept the message";
      await db
        .update(d)
        .set({
          status: result.delivered ? "delivered" : retry ? "failed" : "dead_letter",
          deliveredAt: result.delivered ? now : null,
          updatedAt: now,
          provider: result.provider,
          providerMessageId: result.messageId,
          errorSummary: result.delivered ? null : errorSummary,
          nextAttemptAt: retry
            ? new Date(now.getTime() + RETRY_DELAY_MS * 2 ** (delivery.attempts - 1))
            : null,
          payloadEncrypted: result.delivered ? null : undefined,
        })
        .where(eq(d.id, deliveryId));
      if (retry) throw new Error(errorSummary);
    },
    { connection: createBullMQConnectionOptions(redis), prefix: BULLMQ_KEY_PREFIX, concurrency: 4 },
  );
  return wrapManagedWorker(worker, { logTag: "notifications", queueName });
}
