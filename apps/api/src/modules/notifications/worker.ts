import { type Database, decryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  NOTIFICATION_DELIVERY_ERROR_CODES,
  QUEUED_NOTIFICATION_DELIVERY_STATUSES,
} from "@tenson/shared";
import { type Queue, UnrecoverableError, Worker } from "bullmq";
import { and, asc, eq, inArray, isNotNull, isNull, lte, or, type SQL, sql } from "drizzle-orm";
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
const users = schema.sysUsers;
export const activeRecipient = and(
  isNull(users.deletedAt),
  eq(users.banned, false),
  eq(users.serviceAccount, false),
);

async function ownsDestination(
  db: Database,
  adapter: NotificationChannelAdapter,
  userId: string,
  address: string,
) {
  const [user] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), activeRecipient));
  if (!user) return false;
  return adapter.ownsDestination
    ? adapter.ownsDestination(user, address)
    : adapter.destination(user)?.address === address;
}

export const queuedDeliveryColumns = {
  id: d.id,
  status: d.status,
  attempts: d.attempts,
  maxAttempts: d.maxAttempts,
  nextAttemptAt: d.nextAttemptAt,
};
type QueuedDelivery = Pick<typeof d.$inferSelect, keyof typeof queuedDeliveryColumns>;

const queuedStatuses = new Set<string>(QUEUED_NOTIFICATION_DELIVERY_STATUSES);

export async function enqueueNotifications(queue: Queue<NotificationJob>, rows: QueuedDelivery[]) {
  // A stable job ID lets dispatch and recovery race without scheduling a second send.
  const jobs = rows
    .filter(({ status }) => queuedStatuses.has(status))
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
  const uncertain = NOTIFICATION_DELIVERY_ERROR_CODES.OUTCOME_UNKNOWN;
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
        .where(
          and(eq(d.id, deliveryId), inArray(d.status, [...QUEUED_NOTIFICATION_DELIVERY_STATUSES])),
        )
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
      let payload: NotificationPayload;
      let cancelled: boolean;
      let adapter: NotificationChannelAdapter;
      try {
        const resolvedAdapter = registry.channels.get(delivery.channel);
        if (!resolvedAdapter) throw new Error(`Unknown notification channel: ${delivery.channel}`);
        adapter = resolvedAdapter;
        const { receipt: source, ...message } = JSON.parse(
          decryptField(delivery.payloadEncrypted!, fieldCryptoKeyRing, payloadContext(deliveryId)),
        ) as NotificationPayload & { receipt?: NotificationReceipt };
        payload = message;
        receipt = source;
        // 延迟和重放都可能晚于来源过期、用户停用或原地址转让。
        cancelled = Boolean(
          (delivery.cancellationKey &&
            binding?.isCurrent &&
            !(await binding.isCurrent(delivery.cancellationKey))) ||
          (delivery.recipientUserId &&
            !(await ownsDestination(db, adapter, delivery.recipientUserId, payload.address))),
        );
      } catch {
        // 尚未调用渠道，释放本次领取的发送次数，不把载荷或数据库错误写进队列。
        await db
          .update(d)
          .set({
            status: "dead_letter",
            attempts: delivery.attempts - 1,
            errorSummary: NOTIFICATION_DELIVERY_ERROR_CODES.PREPARATION_FAILED,
            updatedAt: new Date(),
          })
          .where(eq(d.id, deliveryId));
        return;
      }
      const errorSummary = NOTIFICATION_DELIVERY_ERROR_CODES.TRANSPORT_REJECTED;
      let outcome: Partial<typeof d.$inferInsert> & Pick<typeof d.$inferSelect, "status">;
      if (cancelled) {
        // 取消未尝试发送，仍须随投递终态向来源写回该渠道的结果。
        outcome = {
          status: "cancelled",
          attempts: delivery.attempts - 1,
          payloadEncrypted: null,
          errorSummary: null,
        };
      } else {
        let result: Awaited<ReturnType<NotificationChannelAdapter["send"]>>;
        try {
          result = await withTimeout(15_000, (signal) => adapter.send(payload, signal));
        } catch {
          // A provider exception can echo the entire private message. Never forward it to BullMQ.
          result = { delivered: false };
        }
        outcome = {
          status: result.delivered
            ? "delivered"
            : delivery.attempts < delivery.maxAttempts
              ? "failed"
              : "dead_letter",
          provider: result.provider,
          providerMessageId: result.messageId,
          errorSummary: result.delivered ? null : errorSummary,
          payloadEncrypted: result.delivered ? null : undefined,
        };
      }
      const now = new Date();
      const { status } = outcome;
      const retry = status === "failed";
      const saveOutcome = async (tx: Pick<Database, "update">) => {
        const updated = await tx
          .update(d)
          .set({
            ...outcome,
            updatedAt: now,
            deliveredAt: status === "delivered" ? now : null,
            nextAttemptAt: retry
              ? new Date(now.getTime() + RETRY_DELAY_MS * 2 ** (delivery.attempts - 1))
              : null,
          })
          .where(and(eq(d.id, deliveryId), eq(d.status, "delivering")));
        if (updated.rowCount && receipt && !retry) {
          await binding?.receipt?.record(tx, receipt, { channel: delivery.channel, status });
        }
        return updated;
      };
      const parentId = status === "delivered" ? delivery.replayedFromId : null;
      try {
        if (parentId || (receipt && !retry)) {
          // The receipt and removal of the original retry payload must commit together.
          await db.transaction(async (tx) => {
            const updated = await saveOutcome(tx);
            if (updated.rowCount && parentId) {
              // 连续死信只保留审计链，成功后一次擦除所有祖先的临时载荷。
              await tx.update(d).set({ payloadEncrypted: null }).where(sql`${d.id} in (
                with recursive parents(id) as (
                  select ${parentId}::text
                  union all
                  select ${d.replayedFromId} from ${d} join parents on ${d.id} = parents.id
                )
                select id from parents
              )`);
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
      // 发送时限不包括资格查询和回执提交，只有真正脱队的出站投递才能判为中断。
      const claims = await db
        .select({ id: d.id })
        .from(d)
        .where(
          and(
            eq(d.status, "delivering"),
            isNotNull(d.payloadEncrypted),
            lte(d.updatedAt, new Date(Date.now() - 30_000)),
          ),
        )
        .orderBy(asc(d.updatedAt))
        .limit(100);
      const claimStates = await Promise.all(
        claims.map(async ({ id }) => ({ id, state: await queue.getJobState(id) })),
      );
      const interruptedIds = claimStates
        .filter(({ state }) => state === "unknown")
        .map(({ id }) => id);
      if (interruptedIds.length) await closeInterrupted(inArray(d.id, interruptedIds));
      const due = await db
        .select(queuedDeliveryColumns)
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
