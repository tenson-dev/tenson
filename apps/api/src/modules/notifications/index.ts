export {
  defineNotification,
  defineNotificationTopic,
  type NotificationOptions,
  type NotificationChannelAdapter,
} from "./registry";

import { createHash, randomUUID } from "node:crypto";

import { type Database, encryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import { REALTIME_EVENT_TYPES, type RealtimeEnvelope } from "@tenson/shared";
import { siteNameSetting } from "@tenson/shared/settings";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { getSystemRegionalPreferences } from "../../lib/http/i18n";
import {
  createManagedQueueHandle,
  createManagedWorkerPool,
  QUEUE_NAMES,
  type QueueRegistry,
} from "../../lib/infra/bullmq";
import { maskMailAddress, type MailNotificationAdapter } from "../../lib/infra/mail";
import { RELEASE_LOCK_LUA } from "../../lib/redis/lock";
import { REDIS_KEY_PREFIXES } from "../../lib/redis/namespaces";
import { findActiveHumanUserIdsWithPermission } from "../authz/bindings";
import type { DomainEventDefinition, DomainEventRegistry } from "../domain-events";
import type { RealtimeEventHub } from "../events/hub";
import type { SettingsReader } from "../settings/reader";
import { inAppChannel, emailChannel } from "./channels";
import { renderNotification, renderNotificationEmail } from "./email";
import { defaultNotificationPreferences, topicChannel } from "./preferences";
import { quietHoursDelay } from "./quiet-hours";
import {
  NotificationRegistry,
  type NotificationOptions,
  type NotificationPayload,
  type NotificationReceipt,
} from "./registry";
import {
  type NotificationJob,
  activeRecipient,
  enqueueNotifications,
  payloadContext,
  queuedDeliveryColumns,
  startNotificationWorker,
  RETRY_DELAY_MS,
} from "./worker";

const deliveries = schema.sysNotificationDeliveries;
// A configured mailbox that belongs to any User must never bypass permissions or preferences.
async function externalRecipients(db: Database, addresses: readonly string[]) {
  if (!addresses.length) return [];
  const external = new Map(addresses.map((address) => [address.toLowerCase(), address]));
  const email = sql<string>`lower(${schema.sysUsers.email})`;
  const registered = await db
    .select({ email })
    .from(schema.sysUsers)
    .where(inArray(email, [...external.keys()]));
  for (const user of registered) external.delete(user.email);
  return [...external.values()];
}

export function createNotificationHub(deps: {
  db: Database;
  redis: Redis;
  queueRegistry: QueueRegistry;
  fieldCryptoKeyRing: FieldCryptoKeyRing | undefined;
  events: DomainEventRegistry;
  settings: SettingsReader;
  eventHub: RealtimeEventHub;
  appUrl?: string;
  mailer: () => MailNotificationAdapter | undefined;
  options: NotificationOptions & Required<Pick<NotificationOptions, "topics" | "definitions">>;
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
      const p = schema.sysUserNotificationPreferences;
      const users = await db
        .select({
          id: u.id,
          email: u.email,
          locale: u.locale,
          timezone: u.timezone,
          subscriptions: p,
        })
        .from(u)
        .leftJoin(p, eq(p.userId, u.id))
        .where(and(inArray(u.id, ids), activeRecipient));
      const external = await externalRecipients(db, definition.externalEmails?.() ?? []);
      if (!users.length && !external.length) continue;
      const dedupeKey = definition.dedupeKey?.(data);
      const [defaults, siteName, actionRecipients] = await Promise.all([
        getSystemRegionalPreferences(settings),
        settings.get(siteNameSetting),
        definition.actionPermission
          ? findActiveHumanUserIdsWithPermission(db, definition.actionPermission).then(
              (ids) => new Set(ids),
            )
          : undefined,
      ]);
      // 静音按派发瞬间的本地时钟判断。队列与恢复任务则共用绝对执行时间。
      const dispatchedAt = new Date();
      const now = options.now?.() ?? dispatchedAt;
      const cancellationKey = definition.cancellationKey?.(data);
      const intent = definition.channelIntent?.(data);
      const receipts = new Map<string, NotificationReceipt>();
      const snapshots: (typeof schema.sysNotifications.$inferInsert)[] = [];
      const signals: Array<() => Promise<unknown>> = [];
      const rows: (typeof deliveries.$inferInsert)[] = [];
      if (external.length) {
        // External recipients have neither an Account Center nor access to private actions.
        const severity = definition.severity;
        const message = definition.render(data, defaults, { canAct: false });
        const mail =
          fieldCryptoKeyRing && deps.mailer()?.degraded === false
            ? renderNotificationEmail({ ...message, ...defaults, severity, siteName })
            : null;
        for (const address of external) {
          const id = randomUUID();
          const payload: NotificationPayload | null = mail && {
            address,
            title: mail.subject,
            body: mail.text,
            html: mail.html,
            topicKey,
            severity,
          };
          rows.push({
            id,
            eventType: event.type,
            topicKey,
            channel: email.key,
            cancellationKey,
            dedupeKey,
            destinationMasked: maskMailAddress(address),
            status: payload ? "pending" : "skipped_degraded",
            payloadEncrypted: payload
              ? encryptField(JSON.stringify(payload), fieldCryptoKeyRing!, payloadContext(id))
              : null,
          });
        }
      }
      for (const user of users) {
        const preferences = {
          locale: user.locale ?? defaults.locale,
          timezone: user.timezone ?? defaults.timezone,
        };
        const receipt = definition.receipt && {
          reference: definition.receipt.reference(data),
          locale: preferences.locale,
        };
        if (receipt) receipts.set(user.id, receipt);
        const canAct = !actionRecipients || actionRecipients.has(user.id);
        const rendered = definition.render(data, preferences, { canAct });
        const severity = definition.severity;
        const { message, email: formatEmail } = renderNotification({
          ...rendered,
          ...preferences,
          actionUrl: canAct ? rendered.actionUrl : undefined,
          severity,
          siteName,
          appUrl: deps.appUrl,
        });
        const subscriptions = user.subscriptions ?? defaultNotificationPreferences;
        const delay =
          subscriptions.quietHoursEnabled && !topic.mandatory
            ? quietHoursDelay(
                now,
                preferences.timezone,
                subscriptions.quietHoursStart,
                subscriptions.quietHoursEnd,
              )
            : 0;
        const enabled = new Set<string>();
        for (const channel of registry.channels.keys()) {
          if (intent && !intent.includes(channel)) continue;
          // 只追踪主题声明或用户明确配置的渠道，避免为无关的扩展渠道生成跳过记录。
          if (
            !topic.defaultChannels.includes(channel) &&
            subscriptions.topicOverrides[topicKey]?.[channel] === undefined
          )
            continue;
          if (
            definition.requiredChannels?.includes(channel) ||
            topicChannel(topic, channel, subscriptions).effective
          ) {
            enabled.add(channel);
          } else {
            rows.push({
              id: randomUUID(),
              eventType: event.type,
              topicKey,
              channel,
              recipientUserId: user.id,
              dedupeKey,
              status: "skipped_preference",
            });
          }
        }
        const liveSignal =
          definition.inAppMode === "live_signal" ? definition.liveSignalEvent : undefined;
        const notificationId = enabled.has(inApp.key) && !liveSignal ? randomUUID() : undefined;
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
        }
        if (enabled.has(inApp.key)) {
          // A live task owns its current state. Refresh it without adding a second, stale inbox item.
          const id = randomUUID();
          if (liveSignal) {
            // 实时信号没有收件箱快照，Redis 接受发布才算送达。
            signals.push(async () => {
              const accepted = await deps.eventHub.publishToUser(user.id, liveSignal);
              const now = new Date();
              await db
                .update(deliveries)
                .set({
                  status: accepted ? "delivered" : "dead_letter",
                  deliveredAt: accepted ? now : null,
                  errorSummary: accepted ? null : "transport_rejected",
                  updatedAt: now,
                })
                .where(eq(deliveries.id, id));
            });
          } else {
            signals.push(() => inApp.send({ ...payload, address: user.id, silent: delay > 0 }));
          }
          rows.push({
            id,
            notificationId,
            eventType: event.type,
            topicKey,
            channel: inApp.key,
            recipientUserId: user.id,
            dedupeKey,
            status: liveSignal ? "delivering" : "delivered",
            attempts: 1,
            maxAttempts: 1,
            deliveredAt: liveSignal ? null : new Date(),
          });
        }
        for (const channel of enabled) {
          if (channel === inApp.key) continue;
          const adapter = registry.channels.get(channel)!;
          const destination = adapter.destination(user);
          const id = randomUUID();
          let status: typeof deliveries.$inferSelect.status;
          if (delay && topic.quietHoursPolicy === "suppress") status = "skipped_quiet_hours";
          else if (!destination) status = "skipped_no_destination";
          else if (!fieldCryptoKeyRing || !adapter.available()) status = "skipped_degraded";
          else status = delay ? "deferred" : "pending";
          let outbound: NotificationPayload | undefined;
          if (status === "pending" || status === "deferred") {
            outbound = { ...payload, address: destination!.address };
            if (adapter === email) {
              const mail = formatEmail();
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
            nextAttemptAt: status === "deferred" ? new Date(dispatchedAt.getTime() + delay) : null,
            status,
            payloadEncrypted: outbound
              ? encryptField(
                  JSON.stringify({ ...outbound, receipt }),
                  fieldCryptoKeyRing!,
                  payloadContext(id),
                )
              : null,
          });
        }
      }
      if (!rows.length) continue;
      // PostgreSQL is the in-app delivery. Never announce a snapshot before it commits.
      const save = async (tx: Pick<Database, "insert" | "update">) => {
        const saved = await tx
          .insert(deliveries)
          .values(rows)
          .returning({
            recipientUserId: deliveries.recipientUserId,
            channel: deliveries.channel,
            ...queuedDeliveryColumns,
          });
        // Queued channels have no provider result until the Worker commits the receipt.
        if (definition.receipt) {
          for (const entry of saved) {
            if (
              entry.recipientUserId &&
              entry.status !== "pending" &&
              entry.status !== "deferred"
            ) {
              await definition.receipt.record(tx, receipts.get(entry.recipientUserId)!, entry);
            }
          }
        }
        return saved;
      };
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
        snapshots.length || definition.receipt
          ? db.transaction(async (tx) => {
              if (snapshots.length) await tx.insert(schema.sysNotifications).values(snapshots);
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
        ...signals.map((send) => send()),
      ]);
    }
  }
  async function cancelPending(...cancellationKeys: string[]) {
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
          inArray(deliveries.cancellationKey, cancellationKeys),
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
    visibleDuringImpersonation: (event: RealtimeEnvelope) => {
      // 标读事件携带本人完整的未读总数，只有本人的标签页能共享它。
      if (event.type === REALTIME_EVENT_TYPES.NOTIFICATION_READ) return false;
      return (
        event.type !== REALTIME_EVENT_TYPES.NOTIFICATION_CREATED ||
        !registry.topics.get(event.payload.topicKey)?.ownerOnly
      );
    },
    dispatch,
    queue,
    cancelPending,
    startWorker() {
      return workers.track(
        startNotificationWorker({
          db,
          redis,
          fieldCryptoKeyRing: fieldCryptoKeyRing!,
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
