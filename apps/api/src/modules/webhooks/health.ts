import { type Database, schema } from "@tenson/db";
import { webhookAlertSettings } from "@tenson/shared/settings";
import { and, gte, inArray, ne, sql } from "drizzle-orm";

import { type CoreDomainEventBus, webhookHealthDegraded } from "../domain-events/core";
import { resolveStrictSettings, type SettingsReader } from "../settings/reader";

export function healthStatus(
  total: number,
  failed: number,
  minDeliveries: number,
  threshold: number,
): "healthy" | "degraded" | "unhealthy" {
  if (!failed) return "healthy";
  return total >= minDeliveries && failed * 100 > threshold * total ? "unhealthy" : "degraded";
}

async function readHealth(db: Database, settings: SettingsReader, ids?: number[]) {
  const policy = await resolveStrictSettings(settings, webhookAlertSettings);
  const d = schema.sysWebhookDeliveries;
  const now = Date.now();
  const since = new Date(now - policy.windowMinutes * 60_000);
  const day = new Date(now - 86_400_000);
  // A retrying delivery has no outcome. updatedAt is fixed by the terminal transition,
  // including for deliveries which spent most of the window waiting for a retry.
  const window = gte(d.updatedAt, since);
  const rows = await db
    .select({
      id: d.subscriptionId,
      total: sql<number>`count(*) filter (where ${window})`.mapWith(Number),
      failed: sql<number>`count(*) filter (where ${window} and ${d.status}='dead_letter')`.mapWith(
        Number,
      ),
      deliveries24h: sql<number>`count(*) filter (where ${gte(d.updatedAt, day)})`.mapWith(Number),
      deadLetterCount24h:
        sql<number>`count(*) filter (where ${gte(d.updatedAt, day)} and ${d.status}='dead_letter')`.mapWith(
          Number,
        ),
    })
    .from(d)
    .where(
      and(
        ids && inArray(d.subscriptionId, ids),
        ne(d.eventType, "webhook.test"),
        inArray(d.status, ["succeeded", "dead_letter"]),
        gte(d.updatedAt, since < day ? since : day),
      ),
    )
    .groupBy(d.subscriptionId);
  return { policy, rows };
}

export async function summarizeWebhookHealth(db: Database, settings: SettingsReader) {
  const subscriptions = schema.sysWebhookSubscriptions;
  const [[counts], { policy, rows }] = await Promise.all([
    db
      .select({
        subscriptions: sql<number>`count(*)`.mapWith(Number),
        enabled: sql<number>`count(*) filter (where ${subscriptions.enabled})`.mapWith(Number),
      })
      .from(subscriptions),
    readHealth(db, settings),
  ]);
  const stats = { ...counts!, deliveries24h: 0, deadLetterCount24h: 0, degraded: 0, unhealthy: 0 };
  for (const row of rows) {
    stats.deliveries24h += row.deliveries24h;
    stats.deadLetterCount24h += row.deadLetterCount24h;
    const status = healthStatus(
      row.total,
      row.failed,
      policy.minDeliveries,
      policy.failureRateThreshold,
    );
    if (status !== "healthy") stats[status]++;
  }
  return { stats, policy };
}

export async function loadHealth(db: Database, settings: SettingsReader, ids: number[]) {
  const { policy, rows } = await readHealth(db, settings, ids);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Map(
    ids.map((id) => {
      const { total, failed, deadLetterCount24h } = byId.get(id) ?? {
        total: 0,
        failed: 0,
        deadLetterCount24h: 0,
      };
      return [
        id,
        {
          healthStatus: healthStatus(
            total,
            failed,
            policy.minDeliveries,
            policy.failureRateThreshold,
          ),
          deadLetterCount24h,
        },
      ];
    }),
  );
}

export async function alertIfUnhealthy(
  {
    db,
    settings,
    domainEventBus,
  }: { db: Database; settings: SettingsReader; domainEventBus: CoreDomainEventBus },
  subscription: { id: number; name: string },
) {
  const {
    policy,
    rows: [row],
  } = await readHealth(db, settings, [subscription.id]);
  if (
    !row ||
    healthStatus(row.total, row.failed, policy.minDeliveries, policy.failureRateThreshold) !==
      "unhealthy"
  )
    return;
  await domainEventBus.publish(webhookHealthDegraded.type, {
    subscriptionId: subscription.id,
    name: subscription.name,
    minutes: policy.windowMinutes,
    total: row.total,
    failed: row.failed,
    threshold: policy.failureRateThreshold,
    cooldownSeconds: policy.cooldownMinutes * 60,
    occurredAt: new Date(),
  });
}
