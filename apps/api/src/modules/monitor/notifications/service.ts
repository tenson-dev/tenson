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
import { type AuthzSnapshot, MAX_NOTIFICATION_REPLAY_BATCH } from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import { and, asc, desc, eq, gte, inArray, isNotNull, lte, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../../lib/errors";
import { createApiTranslator } from "../../../lib/http/i18n";
import { recordCommittedAuditDiff } from "../../../middlewares/audit";
import type { createNotificationHub } from "../../notifications";
import { enqueueNotifications, payloadContext } from "../../notifications/worker";
import type { replayRequest, listQuery } from "./schema";

const d = schema.sysNotificationDeliveries;

function deliveryFilter(input: Omit<z.output<typeof listQuery>, "page" | "pageSize">) {
  return and(
    input.status && eq(d.status, input.status),
    input.channel ? eq(d.channel, input.channel) : undefined,
    input.topicKey ? eq(d.topicKey, input.topicKey) : undefined,
    input.eventType ? eq(d.eventType, input.eventType) : undefined,
    input.createdFrom ? gte(d.createdAt, new Date(input.createdFrom)) : undefined,
    input.createdTo ? lte(d.createdAt, new Date(input.createdTo)) : undefined,
    matchesKeyword(
      input.keyword,
      d.id,
      d.destinationMasked,
      d.eventType,
      d.topicKey,
      d.errorSummary,
    ),
  );
}

export function createNotificationMonitorService(
  db: Database,
  notifications: ReturnType<typeof createNotificationHub>,
  keyRing: FieldCryptoKeyRing,
) {
  const child = alias(d, "replayed");
  const replayable = and(
    eq(d.status, "dead_letter"),
    isNotNull(d.payloadEncrypted),
    notExists(
      db
        .select({ id: child.id })
        .from(child)
        .where(
          and(
            eq(child.replayedFromId, d.id),
            inArray(child.status, ["pending", "deferred", "delivering", "failed", "delivered"]),
          ),
        ),
    ),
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

  async function replay(actor: AuthzSnapshot, input: z.output<typeof replayRequest>) {
    const ids = "deliveryIds" in input ? [...new Set(input.deliveryIds)] : undefined;
    const where = and(
      visibleTo(actor),
      "filters" in input ? deliveryFilter(input.filters) : inArray(d.id, ids!),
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
          id: d.id,
          replayedFromId: d.replayedFromId,
          status: d.status,
          attempts: d.attempts,
          maxAttempts: d.maxAttempts,
          nextAttemptAt: d.nextAttemptAt,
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
    async replay(actor: AuthzSnapshot, id: string) {
      const { saved } = await replay(actor, { deliveryIds: [id], dryRun: false });
      return { id: saved[0]!.id };
    },
    async batchReplay(actor: AuthzSnapshot, input: z.output<typeof replayRequest>) {
      const { matched, saved } = await replay(actor, input);
      return { matched, enqueued: saved.length, limit: MAX_NOTIFICATION_REPLAY_BATCH };
    },
    async list(
      actor: AuthzSnapshot,
      { page, pageSize, ...filters }: z.output<typeof listQuery>,
      locale: Locale,
    ) {
      const where = and(visibleTo(actor), deliveryFilter(filters));
      const t = createApiTranslator(locale);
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
            errorSummary: d.errorSummary,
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
        topics: Array.from(notifications.topics.values(), choice),
        eventTypes: notifications.eventTypes,
      };
    },
  };
}
