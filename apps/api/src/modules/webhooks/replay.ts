import { randomUUID } from "node:crypto";

import { type Database, schema } from "@tenson/db";
import { and, asc, count, eq, exists, gte, inArray, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { z } from "zod";

import { DomainError } from "../../lib/errors";
import {
  MAX_REPLAY_BATCH,
  type batchReplayBodySchema,
  type listWebhookDeliveriesQuerySchema,
} from "./schema";
import { assertSafeWebhookUrl, type WebhookUrlValidationOptions } from "./ssrf";

const d = schema.sysWebhookDeliveries;
const s = schema.sysWebhookSubscriptions;

export function deliveryWhere(
  query: Omit<z.output<typeof listWebhookDeliveriesQuerySchema>, "page" | "pageSize">,
) {
  return and(
    query.subscriptionId !== undefined ? eq(d.subscriptionId, query.subscriptionId) : undefined,
    query.eventType !== undefined ? eq(d.eventType, query.eventType) : undefined,
    query.status !== undefined ? eq(d.status, query.status) : undefined,
    query.createdFrom ? gte(d.createdAt, new Date(query.createdFrom)) : undefined,
    query.createdTo ? lte(d.createdAt, new Date(query.createdTo)) : undefined,
  );
}

export async function prepareBatchReplay(
  db: Database,
  input: z.output<typeof batchReplayBodySchema>,
  urlValidation?: WebhookUrlValidationOptions,
) {
  const ids = "deliveryIds" in input ? [...new Set(input.deliveryIds)] : undefined;
  const where = "filters" in input ? deliveryWhere(input.filters) : inArray(d.id, ids!);
  const child = alias(d, "child");
  const alreadyReplayed = input.excludeAlreadyReplayed
    ? exists(
        db
          .select({ id: child.id })
          .from(child)
          .where(
            and(
              eq(child.replayedFromId, d.id),
              inArray(child.status, ["pending", "delivering", "succeeded"]),
            ),
          ),
      )
    : sql`false`;
  // A filter preview must report the full selection even when it is too large to execute.
  if (input.dryRun && "filters" in input) {
    const [result] = await db
      .select({
        matched: count(),
        skippedDisabled: sql<number>`count(*) filter (where ${s.enabled} is not true)`.mapWith(
          Number,
        ),
        skippedAlreadyReplayed:
          sql<number>`count(*) filter (where ${s.enabled} and ${alreadyReplayed})`.mapWith(Number),
      })
      .from(d)
      .leftJoin(s, eq(s.id, d.subscriptionId))
      .where(where);
    return { summary: { ...result!, enqueued: 0 }, jobs: [] };
  }
  return db.transaction(async (tx) => {
    // Lock originals in a stable order. The subsequent statement sees children committed
    // by a concurrent batch while this one was waiting for the same originals.
    const candidates = tx
      .select({ id: d.id, status: d.status })
      .from(d)
      .where(where)
      .orderBy(asc(d.id))
      .limit(MAX_REPLAY_BATCH + 1);
    const originals = await (input.dryRun ? candidates : candidates.for("update"));
    if (originals.length > MAX_REPLAY_BATCH)
      throw DomainError.badRequest("errors.webhookReplayLimit");
    const eligible = originals
      .filter((row) => row.status === "failed" || row.status === "dead_letter")
      .map((row) => row.id);
    // Deleting a subscription cascades to its deliveries, including explicit selections.
    const missing = ids ? ids.length - originals.length : 0;
    const summary = {
      matched: eligible.length + missing,
      enqueued: 0,
      skippedDisabled: missing,
      skippedAlreadyReplayed: 0,
    };
    const rows = await tx
      .select({
        original: d,
        subscription: { enabled: s.enabled, url: s.url, maxAttempts: s.maxAttempts },
        replayed: sql<boolean>`${alreadyReplayed}`,
      })
      .from(d)
      .leftJoin(s, eq(s.id, d.subscriptionId))
      .where(inArray(d.id, eligible));
    const pending = [];
    for (const { original, subscription, replayed } of rows) {
      if (!subscription?.enabled) {
        summary.skippedDisabled++;
        continue;
      }
      if (replayed) {
        summary.skippedAlreadyReplayed++;
        continue;
      }
      pending.push({
        id: randomUUID(),
        subscriptionId: original.subscriptionId,
        targetUrl: subscription.url,
        maxAttempts: subscription.maxAttempts,
        eventType: original.eventType,
        eventId: original.eventId,
        payload: original.payload,
        replayedFromId: original.id,
      });
    }
    if (!input.dryRun && pending.length) {
      await Promise.all(
        [...new Set(pending.map((row) => row.targetUrl))].map((url) =>
          assertSafeWebhookUrl(url, urlValidation),
        ),
      );
      await tx.insert(d).values(pending);
      summary.enqueued = pending.length;
    }
    return { summary, jobs: input.dryRun ? [] : pending };
  });
}
