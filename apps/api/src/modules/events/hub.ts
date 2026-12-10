import { randomUUID } from "node:crypto";

import {
  formatSessionRevocationMessage,
  parseRealtimeEnvelope,
  REALTIME_EVENT_TYPES,
  type RealtimeEnvelope,
} from "@workspace/shared";
import type { Locale } from "@workspace/shared/i18n";
import type { SSEStreamingApi } from "hono/streaming";
import type { Redis } from "ioredis";

import { createApiTranslator } from "../../lib/i18n";
import { logger } from "../../lib/observability";

type RealtimeEventListener = (event: RealtimeEnvelope) => void;

const DEFAULT_SSE_HEARTBEAT_MS = 25_000;

export interface RealtimeChannelNames {
  readonly prefix: string;
  readonly broadcast: string;
  user: (userId: string) => string;
  session: (sessionId: string) => string;
}

export function resolveDefaultEventChannelPrefix(redis: Redis): string {
  const dbIndex =
    typeof redis.options?.db === "number" && redis.options.db > 0 ? redis.options.db : 0;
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

export interface AttachRealtimeStreamOptions {
  userId: string;
  sessionId: string;
  locale: Locale;
  signal: AbortSignal;
  heartbeatMs?: number;
}

export interface CreateRealtimeEventHubOptions {
  redis: Redis;
  /** Optional channel prefix override (defaults to `"sse:"` on DB 0, `"sse:db<N>:"` on isolated test DBs). */
  channelPrefix?: string;
}

export interface RealtimeEventHub {
  readonly channels: RealtimeChannelNames;
  publishBroadcast: (event: RealtimeEnvelope) => Promise<void>;
  publishToUser: (userId: string, event: RealtimeEnvelope) => Promise<void>;
  publishToSession: (sessionId: string, event: RealtimeEnvelope) => Promise<void>;
  /**
   * Attaches a Hono SSE stream to the User's broadcast, user, and session channels, owning
   * serialized writes, keep-alive heartbeats, abort cleanup, and graceful shutdown drainage.
   */
  attachStream: (stream: SSEStreamingApi, options: AttachRealtimeStreamOptions) => Promise<void>;
  getActiveConnectionCount: () => number;
  getSubscribedChannelCount: () => number;
  /**
   * Closes all active HTTP SSE client streams without shutting down Redis Pub/Sub publishing so
   * in-flight background workers can still deliver final events during graceful shutdown.
   */
  drainStreams: () => Promise<void>;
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
                logger.error(
                  {
                    scope: "sse-hub",
                    channel,
                    eventType: event.type,
                    err: error,
                  },
                  "[sse-hub] Listener failed while handling realtime event",
                );
              }
            }
          });
          sub.on("error", (error: unknown) => {
            if (!closed) {
              logger.error(
                {
                  scope: "sse-hub",
                  err: error,
                },
                "[sse-hub] Redis Pub/Sub subscriber error",
              );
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

  async function publishToChannel(channel: string, event: RealtimeEnvelope): Promise<void> {
    if (closed || typeof redis.publish !== "function") {
      return;
    }
    try {
      await redis.publish(channel, JSON.stringify(event));
    } catch (error) {
      logger.error(
        {
          scope: "sse-hub",
          channel,
          eventType: event.type,
          err: error,
        },
        "[sse-hub] Failed to publish realtime event to Redis",
      );
    }
  }

  async function subscribe(
    channelList: readonly string[],
    listener: RealtimeEventListener,
  ): Promise<() => Promise<void>> {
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

    async attachStream(stream, streamOptions) {
      if (streamOptions.signal.aborted || closed) {
        return;
      }

      const heartbeatMs = streamOptions.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;

      const { promise: closedPromise, resolve: resolveClosed } = Promise.withResolvers<void>();

      let closing = false;
      let writeChain = Promise.resolve();
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => Promise<void>) | null = null;
      let closeConnectionHandler: (() => void | Promise<void>) | null = null;

      const onSignalAbort = () => {
        void cleanup();
      };

      const cleanup = async () => {
        if (closing) return;
        closing = true;

        streamOptions.signal.removeEventListener("abort", onSignalAbort);
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }

        if (closeConnectionHandler) {
          activeConnections.delete(closeConnectionHandler);
          closeConnectionHandler = null;
        }

        const unsub = unsubscribe;
        unsubscribe = null;
        if (unsub) {
          await unsub().catch(() => undefined);
        }

        resolveClosed();
      };

      const enqueueWrite = (task: () => Promise<void>) => {
        if (closing || stream.aborted || stream.closed) {
          void cleanup();
          return;
        }
        writeChain = writeChain
          .then(async () => {
            if (closing || stream.aborted || stream.closed) {
              await cleanup();
              return;
            }
            await task();
            // Hono's `StreamingApi.write` swallows write errors internally, so inspect flags explicitly.
            if (stream.aborted || stream.closed) {
              await cleanup();
            }
          })
          .catch(() => {
            void cleanup();
          });
      };

      const translate = createApiTranslator(streamOptions.locale);
      const handleEvent: RealtimeEventListener = (event) => {
        // A Redis event can reach multiple sessions. Use each connection's requested Locale.
        const payload =
          event.type === REALTIME_EVENT_TYPES.SESSION_REVOKED
            ? {
                ...event.payload,
                message: formatSessionRevocationMessage(event.payload, translate),
              }
            : event.payload;
        enqueueWrite(async () => {
          await stream.writeSSE({
            id: randomUUID(),
            event: event.type,
            data: JSON.stringify(payload),
          });
          if (event.type === REALTIME_EVENT_TYPES.SESSION_REVOKED) {
            await cleanup();
          }
        });
      };

      stream.onAbort(() => {
        void cleanup();
      });
      streamOptions.signal.addEventListener("abort", onSignalAbort, { once: true });

      closeConnectionHandler = async () => {
        if (!closing && !stream.aborted && !stream.closed) {
          let writeTimer: ReturnType<typeof setTimeout> | null = null;
          const shutdownWrite = writeChain
            .catch(() => undefined)
            .then(async () => {
              if (stream.aborted || stream.closed) return;
              await stream.writeSSE({
                id: randomUUID(),
                event: REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
                data: JSON.stringify({
                  reason: "draining",
                  retryAfterMs: 1_000,
                  shuttingDownAt: new Date().toISOString(),
                }),
              });
            })
            .catch(() => undefined);

          await Promise.race([
            shutdownWrite,
            new Promise<void>((resolve) => {
              writeTimer = setTimeout(resolve, 500);
              writeTimer.unref?.();
            }),
          ]);
          if (writeTimer) {
            clearTimeout(writeTimer);
          }
        }
        await cleanup();
        if (!stream.closed) {
          await stream.close().catch(() => undefined);
        }
      };
      activeConnections.add(closeConnectionHandler);

      try {
        const unsub = await subscribe(
          [
            channels.broadcast,
            channels.user(streamOptions.userId),
            channels.session(streamOptions.sessionId),
          ],
          handleEvent,
        );

        if (closing) {
          await unsub().catch(() => undefined);
          return;
        }
        unsubscribe = unsub;

        enqueueWrite(async () => {
          await stream.writeSSE({
            id: randomUUID(),
            event: REALTIME_EVENT_TYPES.CONNECTED,
            data: JSON.stringify({
              sessionId: streamOptions.sessionId,
              userId: streamOptions.userId,
              connectedAt: new Date().toISOString(),
            }),
          });
        });

        heartbeatTimer = setInterval(() => {
          enqueueWrite(async () => {
            await stream.write(": keep-alive\n\n");
          });
        }, heartbeatMs);
        heartbeatTimer.unref?.();

        await closedPromise;
        await writeChain.catch(() => undefined);
      } finally {
        await cleanup();
      }
    },

    getActiveConnectionCount() {
      return activeConnections.size;
    },

    getSubscribedChannelCount() {
      return listenersByChannel.size;
    },

    async drainStreams() {
      const closeHandlers = Array.from(activeConnections);
      activeConnections.clear();
      await Promise.allSettled(closeHandlers.map((handler) => Promise.resolve().then(handler)));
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
