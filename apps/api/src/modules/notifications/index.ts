export {
  defineNotification,
  defineNotificationTopic,
  type NotificationOptions,
  type NotificationChannelAdapter,
} from "./registry";

import { createHash, randomUUID } from "node:crypto";

import { type Database, encryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import { siteNameSetting } from "@tenson/shared/settings";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Redis } from "ioredis";

import { getSystemRegionalPreferences } from "../../lib/http/i18n";
import {
  createManagedQueueHandle,
  createManagedWorkerPool,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/infra/bullmq";
import type { MailNotificationAdapter } from "../../lib/infra/mail";
import { RELEASE_LOCK_LUA } from "../../lib/redis/lock";
import { REDIS_KEY_PREFIXES } from "../../lib/redis/namespaces";
import { findActiveHumanUserIdsWithPermission } from "../authz/bindings";
import type { DomainEventDefinition, DomainEventRegistry } from "../domain-events";
import type { RealtimeEventHub } from "../events/hub";
import type { SettingsReader } from "../settings/reader";
import { inAppChannel, emailChannel } from "./channels";
import { assertNotificationAction, notificationBody, renderNotificationEmail } from "./email";
import {
  NotificationRegistry,
  type NotificationOptions,
  type NotificationPayload,
} from "./registry";
import {
  type NotificationJob,
  enqueueNotifications,
  payloadContext,
  startNotificationWorker,
  RETRY_DELAY_MS,
} from "./worker";

const deliveries = schema.sysNotificationDeliveries;
export function createNotificationHub(deps: {
  db: Database;
  redis: Redis;
  queueRegistry: QueueRegistry;
  fieldCryptoKeyRing: FieldCryptoKeyRing;
  events: DomainEventRegistry;
  settings: SettingsReader;
  eventHub: RealtimeEventHub;
  appUrl?: string;
  mailer: () => MailNotificationAdapter | undefined;
  options: NotificationOptions;
}) {
  const { db, redis, queueRegistry, fieldCryptoKeyRing, events, settings, options } = deps;
  const inApp = inAppChannel(deps.eventHub);
  const email = emailChannel(deps.mailer, deps.appUrl);
  const registry = new NotificationRegistry(events, {
    ...options,
    channels: [inApp, email, ...(options.channels ?? [])],
  });
  const workers = createManagedWorkerPool<NotificationJob>();
  const queue = createManagedQueueHandle<NotificationJob>(
    redis,
    QUEUE_NAMES.NOTIFICATION_DELIVERIES,
    {
      queueRegistry,
      defaultJobOptions: {
        removeOnFail: true,
        backoff: { type: "exponential", delay: RETRY_DELAY_MS },
      },
    },
  );

  async function dispatch(event: DomainEventDefinition, data: unknown) {
    for (const definition of registry.definitions.get(event.type) ?? []) {
      const { topicKey } = definition;
      const topic = registry.topics.get(topicKey)!;
      const ids = await definition.recipients(data);
      const u = schema.sysUsers;
      const users = await db
        .select({ id: u.id, email: u.email, locale: u.locale, timezone: u.timezone })
        .from(u)
        .where(
          and(
            inArray(u.id, ids),
            isNull(u.deletedAt),
            eq(u.banned, false),
            eq(u.serviceAccount, false),
          ),
        );
      if (!users.length) continue;
      const dedupeKey = definition.dedupeKey?.(data);
      const [defaults, siteName, actionRecipients] = await Promise.all([
        getSystemRegionalPreferences(settings),
        topic.defaultChannels.includes(email.key) ? settings.get(siteNameSetting) : undefined,
        definition.actionPermission
          ? findActiveHumanUserIdsWithPermission(db, definition.actionPermission).then(
              (ids) => new Set(ids),
            )
          : undefined,
      ]);
      const cancellationKey = definition.cancellationKey?.(data);
      const snapshots: (typeof schema.sysNotifications.$inferInsert)[] = [];
      const signals: NotificationPayload[] = [];
      const rows: (typeof deliveries.$inferInsert)[] = [];
      for (const user of users) {
        const preferences = {
          locale: user.locale ?? defaults.locale,
          timezone: user.timezone ?? defaults.timezone,
        };
        const rendered = definition.render(data, preferences);
        if (rendered.actionUrl !== undefined) assertNotificationAction(rendered.actionUrl);
        const message = {
          title: rendered.title,
          body: notificationBody(rendered, preferences),
          actionUrl:
            actionRecipients && !actionRecipients.has(user.id) ? undefined : rendered.actionUrl,
        };
        const severity = definition.severity;
        const notificationId = topic.defaultChannels.includes(inApp.key) ? randomUUID() : undefined;
        const payload = { ...message, severity, notificationId, topicKey };
        if (notificationId) {
          snapshots.push({
            ...message,
            severity,
            id: notificationId,
            userId: user.id,
            topicKey,
            eventType: event.type,
            dedupeKey,
          });
          signals.push({ ...payload, address: user.id });
          rows.push({
            id: randomUUID(),
            notificationId,
            eventType: event.type,
            topicKey,
            channel: inApp.key,
            recipientUserId: user.id,
            dedupeKey,
            status: "delivered",
            attempts: 1,
            maxAttempts: 1,
            deliveredAt: new Date(),
          });
        }
        for (const channel of topic.defaultChannels) {
          if (channel === inApp.key) continue;
          const adapter = registry.channels.get(channel)!;
          const destination = adapter.destination(user);
          const id = randomUUID();
          const status = !destination
            ? "skipped_no_destination"
            : adapter.available()
              ? "pending"
              : "skipped_degraded";
          let outbound: NotificationPayload | undefined;
          if (status === "pending") {
            outbound = { ...payload, address: destination!.address };
            if (adapter === email) {
              const mail = renderNotificationEmail({
                ...message,
                ...preferences,
                severity,
                siteName: siteName!,
                appUrl: deps.appUrl!,
              });
              outbound = { ...outbound, title: mail.subject, body: mail.text, html: mail.html };
            }
          }
          rows.push({
            id,
            notificationId,
            eventType: event.type,
            topicKey,
            channel,
            recipientUserId: user.id,
            cancellationKey,
            dedupeKey,
            destinationMasked: destination?.masked,
            status,
            payloadEncrypted: outbound
              ? encryptField(JSON.stringify(outbound), fieldCryptoKeyRing, payloadContext(id))
              : null,
          });
        }
      }
      // PostgreSQL is the in-app delivery. Never announce a snapshot before it commits.
      const save = (tx: Pick<Database, "insert">) =>
        tx.insert(deliveries).values(rows).returning({
          id: deliveries.id,
          status: deliveries.status,
          maxAttempts: deliveries.maxAttempts,
          attempts: deliveries.attempts,
          nextAttemptAt: deliveries.nextAttemptAt,
        });
      let cooldown: { key: string; owner: string } | undefined;
      if (dedupeKey !== undefined) {
        const ttl =
          typeof definition.cooldownSeconds === "function"
            ? definition.cooldownSeconds(data)
            : definition.cooldownSeconds!;
        // One cooldown covers the whole audience and every channel. Keep domain keys out of Redis.
        const suffix = createHash("sha256")
          .update(JSON.stringify([topicKey, dedupeKey]))
          .digest("hex");
        cooldown = { key: REDIS_KEY_PREFIXES.notificationCooldown + suffix, owner: randomUUID() };
        if (!(await redis.set(cooldown.key, cooldown.owner, "EX", ttl, "NX"))) continue;
      }
      const saved = await (
        snapshots.length
          ? db.transaction(async (tx) => {
              await tx.insert(schema.sysNotifications).values(snapshots);
              return save(tx);
            })
          : save(db)
      ).catch(async (error: unknown) => {
        // A rolled-back dispatch must not silence the next event or clear a newer cooldown.
        if (cooldown) await redis.eval(RELEASE_LOCK_LUA, 1, cooldown.key, cooldown.owner);
        throw error;
      });
      await Promise.all([
        enqueueNotifications(queue.getQueue(), saved),
        ...signals.map((payload) => inApp.send(payload, AbortSignal.timeout(15000))),
      ]);
    }
  }
  async function cancelPending(cancellationKey: string) {
    // The database transition decides whether cancellation or a Worker claim wins.
    const cancelled = await db
      .update(deliveries)
      .set({
        status: "cancelled",
        payloadEncrypted: null,
        nextAttemptAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(deliveries.cancellationKey, cancellationKey),
          inArray(deliveries.status, ["pending", "deferred"]),
        ),
      )
      .returning({ id: deliveries.id });
    await Promise.all(cancelled.map((row) => queue.getQueue().remove(row.id)));
    return cancelled.length;
  }
  return {
    topics: registry.topics,
    channels: registry.channels,
    eventTypes: [...registry.definitions.keys()],
    dispatch,
    queue,
    cancelPending,
    startWorker() {
      return workers.track(
        startNotificationWorker({
          db,
          redis,
          fieldCryptoKeyRing,
          registry,
          queue: queue.getQueue(),
        }),
      );
    },
    async close() {
      await workers.drainAll();
      await queue.close();
    },
  };
}
