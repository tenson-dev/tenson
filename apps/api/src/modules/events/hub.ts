import { parseRealtimeEnvelope, type RealtimeEvent } from "@workspace/shared";
import type { Redis } from "ioredis";

export type RealtimeEventListener = (event: RealtimeEvent) => void;

export interface RealtimeChannelNames {
  readonly prefix: string;
  readonly broadcast: string;
  user: (userId: string) => string;
  session: (sessionId: string) => string;
}

export function resolveDefaultEventChannelPrefix(redis: Redis): string {
  const dbIndex =
    typeof redis === "object" &&
    redis !== null &&
    "options" in redis &&
    typeof redis.options?.db === "number" &&
    redis.options.db > 0
      ? redis.options.db
      : 0;
  return dbIndex > 0 ? `sse:db${dbIndex}:` : "sse:";
}

export function buildRealtimeChannelNames(prefix = "sse:"): RealtimeChannelNames {
  return {
    prefix,
    broadcast: `${prefix}broadcast`,
    user: (userId: string) => `${prefix}user:${userId}`,
    session: (sessionId: string) => `${prefix}session:${sessionId}`,
  };
}

export interface CreateRealtimeEventHubOptions {
  redis: Redis;
  /** Optional channel prefix override (defaults to `"sse:"` on DB 0, `"sse:db<N>:"` on isolated test DBs). */
  channelPrefix?: string;
}

export interface RealtimeEventHub {
  readonly channels: RealtimeChannelNames;
  publishBroadcast: (event: RealtimeEvent) => Promise<void>;
  publishToUser: (userId: string, event: RealtimeEvent) => Promise<void>;
  publishToSession: (sessionId: string, event: RealtimeEvent) => Promise<void>;
  subscribe: (
    channelList: readonly string[],
    listener: RealtimeEventListener,
  ) => Promise<() => Promise<void>>;
  registerConnection: (closeHandler: () => void | Promise<void>) => () => void;
  getActiveConnectionCount: () => number;
  getSubscribedChannelCount: () => number;
  close: () => Promise<void>;
}

/**
 * Multi-replica SSE event hub backed by a lazily initialized dedicated ioredis Pub/Sub subscriber
 * connection. Tracks reference-counted channel subscriptions and active stream handles so
 * disconnects never leak listeners and graceful shutdown closes every open stream cleanly.
 */
export function createRealtimeEventHub(options: CreateRealtimeEventHubOptions): RealtimeEventHub {
  const { redis } = options;
  const channels = buildRealtimeChannelNames(
    options.channelPrefix ?? resolveDefaultEventChannelPrefix(redis),
  );

  let subscriber: Redis | null = null;
  let subscriberInitPromise: Promise<Redis> | null = null;
  let closed = false;

  const listenersByChannel = new Map<string, Set<RealtimeEventListener>>();
  const pendingSubscribes = new Map<string, Promise<void>>();
  const activeConnections = new Set<() => void | Promise<void>>();

  async function ensureSubscriber(): Promise<Redis> {
    if (closed) {
      throw new Error("Realtime event hub is closed");
    }
    if (subscriber) {
      return subscriber;
    }
    if (!subscriberInitPromise) {
      subscriberInitPromise = Promise.resolve()
        .then(() => {
          if (closed) {
            throw new Error("Realtime event hub is closed");
          }
          if (typeof redis.duplicate !== "function") {
            throw new Error("Redis client does not support duplicate() for Pub/Sub");
          }
          const sub = redis.duplicate();
          sub.on("message", (channel: string, message: string) => {
            const listeners = listenersByChannel.get(channel);
            if (!listeners || listeners.size === 0) return;

            const event = parseRealtimeEnvelope(message);
            if (!event) return;

            for (const listener of Array.from(listeners)) {
              try {
                listener(event);
              } catch (error) {
                console.error("[sse-hub] Listener failed while handling realtime event", {
                  channel,
                  eventType: event.type,
                  error: error instanceof Error ? error.message : String(error),
                });
              }
            }
          });
          sub.on("error", (error: unknown) => {
            if (!closed) {
              console.error("[sse-hub] Redis Pub/Sub subscriber error", {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          });
          if (closed) {
            sub.disconnect();
            throw new Error("Realtime event hub is closed");
          }
          subscriber = sub;
          return sub;
        })
        .catch((error) => {
          subscriberInitPromise = null;
          throw error;
        });
    }
    return subscriberInitPromise;
  }

  async function publishToChannel(channel: string, event: RealtimeEvent): Promise<void> {
    if (closed || typeof redis.publish !== "function") {
      return;
    }
    try {
      await redis.publish(channel, JSON.stringify(event));
    } catch (error) {
      console.error("[sse-hub] Failed to publish realtime event to Redis", {
        channel,
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    channels,

    async publishBroadcast(event) {
      await publishToChannel(channels.broadcast, event);
    },

    async publishToUser(userId, event) {
      if (!userId) return;
      await publishToChannel(channels.user(userId), event);
    },

    async publishToSession(sessionId, event) {
      if (!sessionId) return;
      await publishToChannel(channels.session(sessionId), event);
    },

    async subscribe(channelList, listener) {
      const uniqueChannels = Array.from(new Set(channelList.filter((ch) => ch.length > 0)));
      if (uniqueChannels.length === 0) {
        return async () => {};
      }

      const sub = await ensureSubscriber();
      const channelsToSubscribe: string[] = [];
      const existingPending: Promise<void>[] = [];

      for (const channel of uniqueChannels) {
        let listeners = listenersByChannel.get(channel);
        if (!listeners) {
          listeners = new Set();
          listenersByChannel.set(channel, listeners);
          channelsToSubscribe.push(channel);
        } else {
          const inFlight = pendingSubscribes.get(channel);
          if (inFlight) {
            existingPending.push(inFlight);
          }
        }
        listeners.add(listener);
      }

      if (channelsToSubscribe.length > 0) {
        const subPromise = sub
          .subscribe(...channelsToSubscribe)
          .then(() => undefined)
          .finally(() => {
            for (const ch of channelsToSubscribe) {
              pendingSubscribes.delete(ch);
            }
          });
        for (const ch of channelsToSubscribe) {
          pendingSubscribes.set(ch, subPromise);
        }
        existingPending.push(subPromise);
      }

      if (existingPending.length > 0) {
        try {
          await Promise.all(existingPending);
        } catch (error) {
          for (const channel of uniqueChannels) {
            const listeners = listenersByChannel.get(channel);
            listeners?.delete(listener);
            if (listeners && listeners.size === 0) {
              listenersByChannel.delete(channel);
            }
          }
          throw error;
        }
      }

      let unsubscribed = false;
      return async () => {
        if (unsubscribed) return;
        unsubscribed = true;

        const channelsToUnsubscribe: string[] = [];
        for (const channel of uniqueChannels) {
          const listeners = listenersByChannel.get(channel);
          if (!listeners) continue;
          listeners.delete(listener);
          if (listeners.size === 0) {
            listenersByChannel.delete(channel);
            channelsToUnsubscribe.push(channel);
          }
        }

        if (channelsToUnsubscribe.length > 0 && subscriber && !closed) {
          await subscriber.unsubscribe(...channelsToUnsubscribe).catch(() => undefined);
        }
      };
    },

    registerConnection(closeHandler) {
      activeConnections.add(closeHandler);
      return () => {
        activeConnections.delete(closeHandler);
      };
    },

    getActiveConnectionCount() {
      return activeConnections.size;
    },

    getSubscribedChannelCount() {
      return listenersByChannel.size;
    },

    async close() {
      if (closed) return;
      closed = true;

      const closeHandlers = Array.from(activeConnections);
      activeConnections.clear();
      listenersByChannel.clear();

      await Promise.allSettled(closeHandlers.map((handler) => Promise.resolve().then(handler)));

      const sub = subscriber;
      subscriber = null;
      subscriberInitPromise = null;

      if (sub) {
        try {
          await sub.quit();
        } catch {
          sub.disconnect();
        }
      }
    },
  };
}
