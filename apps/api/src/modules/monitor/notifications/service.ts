import { randomUUID } from "node:crypto";

import {
  decryptField,
  encryptField,
  FieldCryptoError,
  type FieldCryptoKeyRing,
  buildDataScopeFilter,
  type Database,
  matchesKeyword,
  schema,
  USER_DATA_SCOPE_COLS,
} from "@tenson/db";
import {
  type AuthzSnapshot,
  MAX_NOTIFICATION_REPLAY_BATCH,
  NOTIFICATION_DELIVERY_ERROR_CODES,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  notExists,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { createApiTranslator } from "../../../lib/http/i18n";
import { recordCommittedAuditDiff } from "../../../middlewares/audit";
import type { createNotificationHub } from "../../notifications";
import {
  enqueueNotifications,
  payloadContext,
  queuedDeliveryColumns,
} from "../../notifications/worker";
import type { replayRequest, listQuery } from "./schema";

const d = schema.sysNotificationDeliveries;

function localizedError(t: ReturnType<typeof createApiTranslator>) {
  return sql<string | null>`case ${d.errorSummary}
    when ${NOTIFICATION_DELIVERY_ERROR_CODES.TRANSPORT_REJECTED} then ${t("notificationDeliveryErrors.transportRejected")}
    when ${NOTIFICATION_DELIVERY_ERROR_CODES.OUTCOME_UNKNOWN} then ${t("notificationDeliveryErrors.outcomeUnknown")}
    when ${NOTIFICATION_DELIVERY_ERROR_CODES.PREPARATION_FAILED} then ${t("notificationDeliveryErrors.preparationFailed")}
  end`;
}

function deliveryFilter(
  input: Omit<z.output<typeof listQuery>, "page" | "pageSize">,
  errorSummary: SQL,
) {
  return and(
    input.status && eq(d.status, input.status),
    input.channel ? eq(d.channel, input.channel) : undefined,
    input.topicKey ? eq(d.topicKey, input.topicKey) : undefined,
    input.eventType ? eq(d.eventType, input.eventType) : undefined,
    input.createdFrom ? gte(d.createdAt, new Date(input.createdFrom)) : undefined,
    input.createdTo ? lt(d.createdAt, new Date(input.createdTo)) : undefined,
    matchesKeyword(input.keyword, d.id, d.destinationMasked, d.eventType, d.topicKey, errorSummary),
  );
}

export function createNotificationMonitorService(
  db: Database,
  notifications: ReturnType<typeof createNotificationHub>,
  keyRing: FieldCryptoKeyRing,
) {
  const child = alias(d, "replayed");
  // 每次重放都延续同一条投递链，只有末尾死信可以再次提交。
  const replayable = and(
    eq(d.status, "dead_letter"),
    isNotNull(d.payloadEncrypted),
    notExists(db.select({ id: child.id }).from(child).where(eq(child.replayedFromId, d.id))),
  )!;

  function visibleTo(actor: AuthzSnapshot) {
    const scope = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
    // Only ALL omits the predicate. NULL external recipients never match a scoped User subquery.
    return (
      scope &&
      inArray(
        d.recipientUserId,
        db.select({ id: schema.sysUsers.id }).from(schema.sysUsers).where(scope),
      )
    );
  }

  function createChild(original: typeof d.$inferSelect) {
    const {
      notificationId,
      recipientUserId,
      topicKey,
      eventType,
      channel,
      destinationMasked,
      maxAttempts,
      cancellationKey,
      dedupeKey,
      payloadEncrypted,
    } = original;
    const id = randomUUID();
    let payload: string;
    try {
      payload = decryptField(payloadEncrypted!, keyRing, payloadContext(original.id));
    } catch (error) {
      if (error instanceof FieldCryptoError)
        throw DomainError.conflict("errors.notificationReplayUnavailable");
      throw error;
    }
    return {
      id,
      notificationId,
      recipientUserId,
      topicKey,
      eventType,
      channel,
      destinationMasked,
      maxAttempts,
      cancellationKey,
      dedupeKey,
      replayedFromId: original.id,
      payloadEncrypted: encryptField(payload, keyRing, payloadContext(id)),
    };
  }

  async function replay(
    actor: AuthzSnapshot,
    input: z.output<typeof replayRequest>,
    locale: Locale,
  ) {
    const ids = "deliveryIds" in input ? [...new Set(input.deliveryIds)] : undefined;
    const where = and(
      visibleTo(actor),
      "filters" in input
        ? deliveryFilter(input.filters, localizedError(createApiTranslator(locale)))
        : inArray(d.id, ids!),
    );
    const eligible = and(where, replayable);
    if (input.dryRun) {
      const matched = await db.$count(d, eligible);
      await recordCommittedAuditDiff({ meta: { dryRun: true, matched } });
      return { matched, saved: [] };
    }
    const result = await db.transaction(async (tx) => {
      // Explicit selections are all-or-nothing. Filter batches skip rows already being replayed.
      const originals = await tx
        .select({ row: d, eligible: replayable.mapWith(Boolean) })
        .from(d)
        .where(ids ? where : eligible)
        .orderBy(asc(d.id))
        .limit(MAX_NOTIFICATION_REPLAY_BATCH + 1)
        .for("update");
      if (originals.length > MAX_NOTIFICATION_REPLAY_BATCH)
        throw DomainError.badRequest("errors.notificationReplayLimit", {
          limit: MAX_NOTIFICATION_REPLAY_BATCH,
        });
      if (ids && originals.length !== ids.length) throw DomainError.notFound("errors.notFound");
      if (originals.some((row) => !row.eligible))
        throw DomainError.conflict("errors.notificationReplayUnavailable");
      const matched = originals.length;
      if (!matched) return { matched, saved: [] };
      // Only children accepted by the partial unique index may be queued when requests race.
      const saved = await tx
        .insert(d)
        .values(originals.map(({ row }) => createChild(row)))
        .onConflictDoNothing()
        .returning({
          ...queuedDeliveryColumns,
          replayedFromId: d.replayedFromId,
        });
      if (ids && saved.length !== matched)
        throw DomainError.conflict("errors.notificationReplayUnavailable");
      return { matched, saved };
    });
    const { matched, saved } = result;
    await recordCommittedAuditDiff({
      meta: {
        matched,
        enqueued: saved.length,
        deliveries: saved.map(({ id, replayedFromId }) => ({ id, replayedFromId })),
      },
    });
    await enqueueNotifications(notifications.queue.getQueue(), saved);
    return result;
  }

  return {
    async replay(actor: AuthzSnapshot, id: string, locale: Locale) {
      const { saved } = await replay(actor, { deliveryIds: [id], dryRun: false }, locale);
      return { id: saved[0]!.id };
    },
    async batchReplay(actor: AuthzSnapshot, input: z.output<typeof replayRequest>, locale: Locale) {
      const { matched, saved } = await replay(actor, input, locale);
      return { matched, enqueued: saved.length, limit: MAX_NOTIFICATION_REPLAY_BATCH };
    },
    async list(
      actor: AuthzSnapshot,
      { page, pageSize, ...filters }: z.output<typeof listQuery>,
      locale: Locale,
    ) {
      const t = createApiTranslator(locale);
      const errorSummary = localizedError(t);
      const where = and(visibleTo(actor), deliveryFilter(filters, errorSummary));
      const choice = ({ key, labelKey }: { key: string; labelKey: string }) => ({
        key,
        label: t(labelKey as Parameters<typeof t>[0]),
      });
      const [rows, total] = await Promise.all([
        db
          .select({
            id: d.id,
            topicKey: d.topicKey,
            eventType: d.eventType,
            channel: d.channel,
            status: d.status,
            destinationMasked: d.destinationMasked,
            errorSummary,
            attempts: d.attempts,
            maxAttempts: d.maxAttempts,
            createdAt: d.createdAt,
            nextAttemptAt: d.nextAttemptAt,
            deliveredAt: d.deliveredAt,
            replayedFromId: d.replayedFromId,
            replayable: replayable.mapWith(Boolean),
          })
          .from(d)
          .where(where)
          .orderBy(desc(d.createdAt), desc(d.id))
          .limit(pageSize)
          .offset((page - 1) * pageSize),
        db.$count(d, where),
      ]);
      return {
        items: rows.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
          deliveredAt: row.deliveredAt?.toISOString() ?? null,
          nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        })),
        total,
        page,
        pageSize,
        channels: Array.from(notifications.channels.values(), choice),
        topics: Array.from(notifications.topics.values(), (topic) => ({
          ...choice(topic),
          group: topic.group,
        })),
        eventTypes: notifications.eventTypes,
      };
    },
  };
}
