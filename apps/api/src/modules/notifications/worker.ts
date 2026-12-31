import { type Database, decryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import { type Queue, UnrecoverableError, Worker } from "bullmq";
import { and, asc, eq, inArray, lte, or, type SQL, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { startReconciliation, withTimeout } from "../../lib/async-utils";
import {
  createBullMQConnectionOptions,
  QUEUE_NAMES,
  wrapManagedWorker,
  BULLMQ_KEY_PREFIX,
} from "../../lib/infra/bullmq";
import { logger } from "../../lib/infra/observability";
import type {
  NotificationRegistry,
  NotificationChannelAdapter,
  NotificationReceipt,
  NotificationPayload,
} from "./registry";

export const RETRY_DELAY_MS = 1000;
export type NotificationJob = { deliveryId: string };

export function payloadContext(recordId: string) {
  return { table: "sys_notification_deliveries", column: "payload_encrypted", recordId };
}

const d = schema.sysNotificationDeliveries;
type QueuedDelivery = Pick<
  typeof d.$inferSelect,
  "id" | "status" | "maxAttempts" | "attempts" | "nextAttemptAt"
>;

export async function enqueueNotifications(queue: Queue<NotificationJob>, rows: QueuedDelivery[]) {
  // A stable job ID lets dispatch and recovery race without scheduling a second send.
  const jobs = rows
    .filter(({ status }) => status === "pending" || status === "failed" || status === "deferred")
    .map((row) => ({
      name: "deliver",
      data: { deliveryId: row.id },
      opts: {
        jobId: row.id,
        attempts: row.maxAttempts - row.attempts,
        delay: row.nextAttemptAt ? Math.max(0, row.nextAttemptAt.getTime() - Date.now()) : 0,
      },
    }));
  if (jobs.length) await queue.addBulk(jobs);
}

export function startNotificationWorker({
  db,
  redis,
  fieldCryptoKeyRing,
  registry,
  queue,
}: {
  db: Database;
  redis: Redis;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  registry: NotificationRegistry;
  queue: Queue<NotificationJob>;
}) {
  const queueName = QUEUE_NAMES.NOTIFICATION_DELIVERIES;
  const uncertain = "Notification Delivery outcome unknown after interruption";
  // A provider may already have accepted the message. Only an explicit replay can send it again.
  function closeInterrupted(condition: SQL) {
    return db
      .update(d)
      .set({ status: "dead_letter", errorSummary: uncertain, updatedAt: new Date() })
      .where(and(eq(d.status, "delivering"), condition));
  }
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
      if (!delivery) {
        // BullMQ can retry the same job after the provider receipt failed to persist.
        const interrupted = await closeInterrupted(eq(d.id, deliveryId));
        if (interrupted.rowCount) throw new UnrecoverableError(uncertain);
        return;
      }
      const binding = registry.definitions
        .get(delivery.eventType)
        ?.find((item) => item.topicKey === delivery.topicKey);
      let receipt: NotificationReceipt | undefined;
      let result: Awaited<ReturnType<NotificationChannelAdapter["send"]>>;
      try {
        // A delayed job or replay can outlive its source before the next scheduled cleanup.
        if (
          delivery.cancellationKey &&
          binding?.isCurrent &&
          !(await binding.isCurrent(delivery.cancellationKey))
        ) {
          await db
            .update(d)
            .set({
              status: "cancelled",
              payloadEncrypted: null,
              updatedAt: new Date(),
            })
            .where(eq(d.id, deliveryId));
          return;
        }
        const adapter = registry.channels.get(delivery.channel)!;
        const { receipt: source, ...payload } = JSON.parse(
          decryptField(delivery.payloadEncrypted!, fieldCryptoKeyRing, payloadContext(deliveryId)),
        ) as NotificationPayload & { receipt?: NotificationReceipt };
        receipt = source;
        result = await withTimeout(15_000, (signal) => adapter.send(payload, signal));
      } catch {
        // A provider exception can echo the entire private message. Never forward it to BullMQ.
        result = { delivered: false };
      }
      const now = new Date();
      const retry = !result.delivered && delivery.attempts < delivery.maxAttempts;
      const errorSummary = "Notification transport did not accept the message";
      const status = result.delivered ? "delivered" : retry ? "failed" : "dead_letter";
      const saveOutcome = async (tx: Pick<Database, "update">) => {
        const updated = await tx
          .update(d)
          .set({
            status,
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
          .where(and(eq(d.id, deliveryId), eq(d.status, "delivering")));
        if (updated.rowCount && receipt && !retry) {
          await binding?.receipt?.record(tx, receipt, { channel: delivery.channel, status });
        }
        return updated;
      };
      const parentId = delivery.replayedFromId;
      try {
        if ((result.delivered && parentId) || (receipt && !retry)) {
          // The receipt and removal of the original retry payload must commit together.
          await db.transaction(async (tx) => {
            const updated = await saveOutcome(tx);
            if (updated.rowCount && result.delivered && parentId) {
              await tx.update(d).set({ payloadEncrypted: null }).where(eq(d.id, parentId));
            }
          });
        } else {
          await saveOutcome(db);
        }
      } catch {
        throw new Error("Could not persist Notification Delivery outcome");
      }
      if (retry) throw new Error(errorSummary);
    },
    { connection: createBullMQConnectionOptions(redis), prefix: BULLMQ_KEY_PREFIX, concurrency: 4 },
  );
  const managed = wrapManagedWorker(worker, { logTag: "notifications", queueName });
  const stop = startReconciliation(
    15_000,
    async () => {
      // Stale claims outlive the 15 s transport timeout, even if no queue job remains.
      await closeInterrupted(lte(d.updatedAt, new Date(Date.now() - 30_000)));
      const due = await db
        .select({
          id: d.id,
          status: d.status,
          maxAttempts: d.maxAttempts,
          attempts: d.attempts,
          nextAttemptAt: d.nextAttemptAt,
        })
        .from(d)
        .where(
          or(
            eq(d.status, "pending"),
            and(inArray(d.status, ["failed", "deferred"]), lte(d.nextAttemptAt, new Date())),
          ),
        )
        .orderBy(asc(d.createdAt))
        .limit(100);
      await enqueueNotifications(queue, due);
    },
    () =>
      logger.error({ scope: "notifications", queueName }, "Notification Delivery recovery failed"),
  );

  return {
    ...managed,
    async close() {
      await stop();
      await managed.close();
    },
  };
}
