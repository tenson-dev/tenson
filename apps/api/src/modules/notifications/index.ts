export {
  defineNotification,
  defineNotificationTopic,
  type NotificationOptions,
  type NotificationChannelAdapter,
} from "./registry";

import { createHash, randomUUID } from "node:crypto";

import { type Database, encryptField, type FieldCryptoKeyRing, schema } from "@tenson/db";
import {
  NOTIFICATION_DELIVERY_ERROR_CODES,
  REALTIME_EVENT_TYPES,
  type RealtimeEnvelope,
} from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";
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
import { renderNotification } from "./email";
import { defaultNotificationPreferences, topicChannel } from "./preferences";
import { quietHoursDelay } from "./quiet-hours";
import {
  NotificationRegistry,
  type NotificationOptions,
  type NotificationPayload,
  type NotificationReceipt,
  type NotificationTopic,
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

  type DeliveryInsert = typeof deliveries.$inferInsert;
  type SnapshotInsert = typeof schema.sysNotifications.$inferInsert;
  type Definition = NonNullable<ReturnType<typeof registry.definitions.get>>[number];
  type DispatchUser = {
    id: string;
    email: string;
    locale: RegionalPreferences["locale"] | null;
    timezone: string | null;
    subscriptions: typeof schema.sysUserNotificationPreferences.$inferSelect | null;
  };

  function planExternalDeliveries(params: {
    eventType: string;
    definition: Definition;
    data: unknown;
    external: string[];
    defaults: RegionalPreferences;
    siteName: string;
    cancellationKey?: string;
    dedupeKey?: string;
  }): DeliveryInsert[] {
    const {
      eventType,
      definition,
      data,
      external,
      defaults,
      siteName,
      cancellationKey,
      dedupeKey,
    } = params;
    // External recipients have neither an Account Center nor access to private actions.
    const { topicKey, severity } = definition;
    const rendered = definition.render(data, defaults, { canAct: false });
    const { message } = renderNotification({
      ...rendered,
      ...defaults,
      actionUrl: undefined,
      severity,
      siteName,
    });
    const canSend = Boolean(fieldCryptoKeyRing && email.available("external"));
    const formatted = canSend
      ? email.format?.(
          {
            ...rendered,
            ...defaults,
            actionUrl: undefined,
            renderedBody: message.body,
            severity,
            siteName,
          },
          { external: true },
        )
      : undefined;
    return external.map((address) => {
      const id = randomUUID();
      const payload: NotificationPayload | null = formatted
        ? { ...message, ...formatted, address, topicKey, severity }
        : null;
      return {
        id,
        eventType,
        topicKey,
        channel: email.key,
        cancellationKey,
        dedupeKey,
        destinationMasked: maskMailAddress(address),
        status: payload ? "pending" : "skipped_degraded",
        payloadEncrypted: payload
          ? encryptField(JSON.stringify(payload), fieldCryptoKeyRing!, payloadContext(id))
          : null,
      };
    });
  }

  function planUserDelivery(params: {
    eventType: string;
    definition: Definition;
    topic: NotificationTopic;
    data: unknown;
    user: DispatchUser;
    defaults: RegionalPreferences;
    siteName: string;
    actionRecipients?: Set<string>;
    dispatchedAt: Date;
    now: Date;
    cancellationKey?: string;
    dedupeKey?: string;
    intent?: readonly string[];
    receipts: Map<string, NotificationReceipt>;
    snapshots: SnapshotInsert[];
    signals: Array<() => Promise<unknown>>;
    rows: DeliveryInsert[];
  }) {
    const {
      eventType,
      definition,
      topic,
      data,
      user,
      defaults,
      siteName,
      actionRecipients,
      dispatchedAt,
      now,
      cancellationKey,
      dedupeKey,
      intent,
      receipts,
      snapshots,
      signals,
      rows,
    } = params;
    const { topicKey, severity } = definition;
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
    const actionUrl = canAct ? rendered.actionUrl : undefined;
    const { message } = renderNotification({
      ...rendered,
      ...preferences,
      actionUrl,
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
        !intent &&
        !topic.defaultChannels.includes(channel) &&
        subscriptions.topicOverrides[topicKey]?.[channel] === undefined
      )
        continue;
      // 声明了规则级 channelIntent（如自动化成功简报）时，仅与全局总开关和静音时段求交，不受主题级覆盖二次拦截。
      const channelEnabled =
        definition.requiredChannels?.includes(channel) ||
        (intent
          ? Boolean(topic.mandatory) || (subscriptions.channelOverrides[channel] ?? true)
          : topicChannel(topic, channel, subscriptions).effective);
      if (channelEnabled) {
        enabled.add(channel);
      } else {
        rows.push({
          id: randomUUID(),
          eventType,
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
        eventType,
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
          const finishedAt = new Date();
          await db
            .update(deliveries)
            .set({
              status: accepted ? "delivered" : "dead_letter",
              deliveredAt: accepted ? finishedAt : null,
              errorSummary: accepted ? null : NOTIFICATION_DELIVERY_ERROR_CODES.TRANSPORT_REJECTED,
              updatedAt: finishedAt,
            })
            .where(eq(deliveries.id, id));
        });
      } else {
        signals.push(() => inApp.send({ ...payload, address: user.id, silent: delay > 0 }));
      }
      rows.push({
        id,
        notificationId,
        eventType,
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
    const formatContext = {
      ...rendered,
      ...preferences,
      actionUrl,
      renderedBody: message.body,
      severity,
      siteName,
    };
    for (const channel of enabled) {
      if (channel === inApp.key) continue;
      const adapter = registry.channels.get(channel)!;
      const destination = adapter.destination(user);
      const id = randomUUID();
      let status: typeof deliveries.$inferSelect.status;
      if (delay && topic.quietHoursPolicy === "suppress") status = "skipped_quiet_hours";
      else if (!destination) status = "skipped_no_destination";
      else if (!fieldCryptoKeyRing || !adapter.available("user")) status = "skipped_degraded";
      else status = delay ? "deferred" : "pending";
      const outbound: NotificationPayload | undefined =
        status === "pending" || status === "deferred"
          ? {
              ...payload,
              ...adapter.format?.(formatContext),
              address: destination!.address,
            }
          : undefined;
      rows.push({
        id,
        notificationId,
        eventType,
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

  async function acquireCooldown(
    definition: Definition,
    data: unknown,
    dedupeKey: string | undefined,
  ) {
    if (dedupeKey === undefined) return { acquired: true as const };
    const ttl =
      typeof definition.cooldownSeconds === "function"
        ? definition.cooldownSeconds(data)
        : definition.cooldownSeconds!;
    // One cooldown covers the whole audience and every channel. Keep domain keys out of Redis.
    const suffix = createHash("sha256")
      .update(JSON.stringify([definition.topicKey, dedupeKey]))
      .digest("hex");
    const lock = { key: REDIS_KEY_PREFIXES.notificationCooldown + suffix, owner: randomUUID() };
    const acquired = Boolean(await redis.set(lock.key, lock.owner, "EX", ttl, "NX"));
    return acquired ? { acquired: true as const, lock } : { acquired: false as const };
  }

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
              (allowed) => new Set(allowed),
            )
          : undefined,
      ]);
      // 静音按派发瞬间的本地时钟判断。队列与恢复任务则共用绝对执行时间。
      const dispatchedAt = new Date();
      const now = options.now?.() ?? dispatchedAt;
      const cancellationKey = definition.cancellationKey?.(data);
      const intent = definition.channelIntent?.(data);
      const receipts = new Map<string, NotificationReceipt>();
      const snapshots: SnapshotInsert[] = [];
      const signals: Array<() => Promise<unknown>> = [];
      const rows: DeliveryInsert[] = external.length
        ? planExternalDeliveries({
            eventType: event.type,
            definition,
            data,
            external,
            defaults,
            siteName,
            cancellationKey,
            dedupeKey,
          })
        : [];
      for (const user of users) {
        planUserDelivery({
          eventType: event.type,
          definition,
          topic,
          data,
          user,
          defaults,
          siteName,
          actionRecipients,
          dispatchedAt,
          now,
          cancellationKey,
          dedupeKey,
          intent,
          receipts,
          snapshots,
          signals,
          rows,
        });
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
      const cooldown = await acquireCooldown(definition, data, dedupeKey);
      if (!cooldown.acquired) continue;
      const saved = await (
        snapshots.length || definition.receipt
          ? db.transaction(async (tx) => {
              if (snapshots.length) await tx.insert(schema.sysNotifications).values(snapshots);
              return save(tx);
            })
          : save(db)
      ).catch(async (error: unknown) => {
        // A rolled-back dispatch must not silence the next event or clear a newer cooldown.
        if (cooldown.lock)
          await redis.eval(RELEASE_LOCK_LUA, 1, cooldown.lock.key, cooldown.lock.owner);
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
