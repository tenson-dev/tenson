import type { Database, schema } from "@tenson/db";
import type { NotificationSeverity, PermissionCode, RealtimeEnvelope } from "@tenson/shared";
import type { RegionalPreferences } from "@tenson/shared/i18n";
import type { z } from "zod";

import type { DomainEventDefinition, DomainEventRegistry } from "../domain-events";

export interface NotificationTopic {
  readonly key: string;
  readonly group: string;
  readonly labelKey: string;
  readonly descriptionKey: string;
  readonly defaultChannels: readonly string[];
  readonly ownerOnly?: boolean;
  readonly mandatory?: boolean;
  readonly quietHoursPolicy?: "defer" | "suppress";
}

export function defineNotificationTopic<const T extends NotificationTopic>(topic: T): T {
  return topic;
}

export interface NotificationMessage {
  title: string;
  body: string;
  actionUrl?: string;
  occurredAt?: Date;
  emailSubject?: string;
}

type InAppMode =
  | { inAppMode?: "inbox"; liveSignalEvent?: never }
  | { inAppMode: "live_signal"; liveSignalEvent: RealtimeEnvelope };

export interface NotificationReceipt {
  reference: string;
  locale: RegionalPreferences["locale"];
}

interface NotificationDefinition<E extends DomainEventDefinition> {
  inAppMode?: InAppMode["inAppMode"];
  liveSignalEvent?: RealtimeEnvelope;
  event: E;
  topicKey: string;
  severity: NotificationSeverity;
  actionPermission?: PermissionCode;
  requiredChannels?: readonly string[];
  channelIntent?(data: z.output<E["payloadSchema"]>): readonly string[];
  receipt?: {
    reference(data: z.output<E["payloadSchema"]>): string;
    record(
      tx: Pick<Database, "update">,
      receipt: NotificationReceipt,
      delivery: Pick<typeof schema.sysNotificationDeliveries.$inferSelect, "channel" | "status">,
    ): Promise<void>;
  };
  externalEmails?(): readonly string[];
  recipients(data: z.output<E["payloadSchema"]>): readonly string[] | Promise<readonly string[]>;
  dedupeKey?(data: z.output<E["payloadSchema"]>): string;
  cooldownSeconds?: number | ((data: z.output<E["payloadSchema"]>) => number);
  cancellationKey?(data: z.output<E["payloadSchema"]>): string;
  isCurrent?(cancellationKey: string): Promise<boolean>;
  render(
    data: z.output<E["payloadSchema"]>,
    preferences: RegionalPreferences,
    access: { canAct: boolean },
  ): NotificationMessage;
}

export function defineNotification<const E extends DomainEventDefinition>(
  definition: NotificationDefinition<E> & InAppMode,
): NotificationDefinition<E> {
  return definition;
}

export interface NotificationPayload extends Omit<
  NotificationMessage,
  "occurredAt" | "emailSubject"
> {
  html?: string;
  address: string;
  topicKey: string;
  severity: NotificationSeverity;
  notificationId?: string;
  silent?: boolean;
}

export interface NotificationFormatContext extends NotificationMessage, RegionalPreferences {
  renderedBody: string;
  severity: NotificationSeverity;
  siteName: string;
}

export interface NotificationChannelAdapter {
  key: string;
  labelKey: string;
  available(scope?: "user" | "external"): boolean;
  destination(user: { id: string; email: string }): { address: string; masked: string } | null;
  ownsDestination?(user: { id: string; email: string }, address: string): boolean;
  format?(
    context: NotificationFormatContext,
    options?: { external?: boolean },
  ): Partial<Pick<NotificationPayload, "title" | "body" | "html">>;
  send(
    message: NotificationPayload,
    signal: AbortSignal,
  ): Promise<{ delivered: boolean; provider?: string; messageId?: string }>;
}

export interface NotificationOptions {
  now?: () => Date;
  topics?: readonly NotificationTopic[];
  channels?: readonly NotificationChannelAdapter[];
  definitions?: readonly NotificationDefinition<DomainEventDefinition>[];
}

export class NotificationRegistry {
  readonly topics = new Map<string, NotificationTopic>();
  readonly channels = new Map<string, NotificationChannelAdapter>();
  readonly definitions = new Map<string, NotificationDefinition<DomainEventDefinition>[]>();

  constructor(
    events: DomainEventRegistry,
    options: Required<Pick<NotificationOptions, "topics" | "channels" | "definitions">>,
  ) {
    for (const channel of options.channels) {
      if (this.channels.has(channel.key))
        throw new Error(`Duplicate notification channel: ${channel.key}`);
      this.channels.set(channel.key, channel);
    }
    for (const topic of options.topics) {
      if (this.topics.has(topic.key)) throw new Error(`Duplicate Notification Topic: ${topic.key}`);
      for (const key of topic.defaultChannels) {
        if (!this.channels.has(key)) throw new Error(`Unknown notification channel: ${key}`);
      }
      this.topics.set(topic.key, topic);
    }
    for (const definition of options.definitions) {
      const { event, topicKey } = definition;
      // The bus has parsed the payload with this exact schema before invoking a subscriber.
      if (events.get(event.type) !== event)
        throw new Error(`Unregistered Domain Event: ${event.type}`);
      if (!this.topics.has(topicKey)) throw new Error(`Unknown Notification Topic: ${topicKey}`);
      if (
        (typeof definition.dedupeKey === "function") !==
        (definition.cooldownSeconds !== undefined)
      ) {
        throw new Error(`Notification deduplication requires a key and a cooldown: ${topicKey}`);
      }
      const bindings = this.definitions.get(event.type) ?? [];
      if (bindings.some((binding) => binding.topicKey === topicKey))
        throw new Error(`Duplicate notification binding: ${event.type} / ${topicKey}`);
      bindings.push(definition);
      this.definitions.set(event.type, bindings);
    }
  }
}
