import { randomUUID } from "node:crypto";

import {
  formatSessionRevocationMessage,
  REALTIME_EVENT_TYPES,
  type RealtimeEnvelope,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import type { SSEStreamingApi } from "hono/streaming";
import type { Redis } from "ioredis";

import { createApiTranslator } from "../../lib/http/i18n";
import { logger } from "../../lib/infra/observability";
import {
  buildRealtimeChannelNames,
  createRealtimeReplay,
  parseNumericEventId,
  type RealtimeChannelNames,
  type RealtimeEventListener,
  type ReplayOptions,
  resolveDefaultEventChannelPrefix,
  resolveReplayKeyPrefix,
  type WireRealtimeMessage,
} from "./replay";
import {
  type AcquireRealtimeConnectionSlotResult,
  type ConnectionLimits,
  createConnectionSlots,
  type RealtimeConnectionSlot,
} from "./slots";

export {
  buildRealtimeChannelNames,
  DEFAULT_SSE_REPLAY_MAX_EVENTS_PER_CHANNEL,
  DEFAULT_SSE_REPLAY_TTL_MS,
  type RealtimeChannelNames,
  resolveDefaultEventChannelPrefix,
} from "./replay";
export {
  type AcquireRealtimeConnectionSlotResult,
  DEFAULT_SSE_MAX_CONNECTIONS_PER_USER,
  DEFAULT_SSE_MAX_GLOBAL_CONNECTIONS,
  type RealtimeConnectionSlot,
} from "./slots";

const DEFAULT_SSE_HEARTBEAT_MS = 25_000;
export const DEFAULT_SSE_SESSION_CHECK_INTERVAL_MS = 30_000;

export interface AttachRealtimeStreamOptions {
  userId: string;
  sessionId: string;
  locale: Locale;
  signal: AbortSignal;
  heartbeatMs?: number;
  lastEventId?: string | null;
  slot?: RealtimeConnectionSlot;
  verifySessionActive?: () => Promise<boolean>;
  canReceive?: (event: RealtimeEnvelope) => boolean;
  sessionCheckIntervalMs?: number;
}

export interface CreateRealtimeEventHubOptions extends ConnectionLimits, ReplayOptions {
  redis: Redis;
  /** Optional channel prefix override (defaults to `"sse:"` on DB 0, `"sse:db<N>:"` on isolated test DBs). */
  channelPrefix?: string;
  sessionCheckIntervalMs?: number;
}

export interface RealtimeEventHub {
  readonly channels: RealtimeChannelNames;
  publishBroadcast: (event: RealtimeEnvelope) => Promise<void>;
  publishToUser: (userId: string, event: RealtimeEnvelope) => Promise<boolean>;
  publishToSession: (sessionId: string, event: RealtimeEnvelope) => Promise<void>;
  /**
   * Reserves a cluster-wide per-User and global concurrent SSE connection slot in Redis before
   * starting a response stream.
   */
  acquireConnectionSlot: (userId: string) => Promise<AcquireRealtimeConnectionSlotResult>;
  /**
   * Attaches a Hono SSE stream to the User's broadcast, user, and session channels, owning
   * serialized writes, Last-Event-ID replay, periodic Session expiry checks, keep-alive heartbeats,
   * abort cleanup, and graceful shutdown drainage.
   */
  attachStream: (stream: SSEStreamingApi, options: AttachRealtimeStreamOptions) => Promise<void>;
  getActiveConnectionCount: () => number;
  getUserConnectionCount: (userId: string) => number;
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
 * connection, bounded per-scope Redis replay buffers for `Last-Event-ID` reconnection,
 * per-User/global connection quotas, and periodic natural Session expiry enforcement.
 */
export function createRealtimeEventHub(options: CreateRealtimeEventHubOptions): RealtimeEventHub {
  const { redis } = options;
  const channelPrefix = options.channelPrefix ?? resolveDefaultEventChannelPrefix(redis);
  const channels = buildRealtimeChannelNames(channelPrefix);
  const replayPrefix = resolveReplayKeyPrefix(redis, options.channelPrefix);
  const state = { draining: false, closed: false };
  const { acquireConnectionSlot, getUserConnectionCount } = createConnectionSlots(
    redis,
    replayPrefix,
    options,
    state,
  );
  const replay = createRealtimeReplay(redis, replayPrefix, options, state);
  const { publishToScope, subscribe, readReplayCursorAndMissedEvents, replayMaxEventsPerChannel } =
    replay;
  const defaultSessionCheckIntervalMs = Math.max(
    50,
    options.sessionCheckIntervalMs ?? DEFAULT_SSE_SESSION_CHECK_INTERVAL_MS,
  );

  const activeConnections = new Set<() => void | Promise<void>>();

  return {
    channels,
    acquireConnectionSlot,

    async publishBroadcast(event) {
      await publishToScope(channels.broadcast, "broadcast", event);
    },

    async publishToUser(userId, event) {
      if (!userId) return false;
      return publishToScope(channels.user(userId), `user:${userId}`, event);
    },

    async publishToSession(sessionId, event) {
      if (!sessionId) return;
      await publishToScope(channels.session(sessionId), `session:${sessionId}`, event);
    },

    async attachStream(stream, streamOptions) {
      let ownedSlot = streamOptions.slot ?? null;
      if (!ownedSlot) {
        const acquired = await acquireConnectionSlot(streamOptions.userId);
        if (!acquired.ok) {
          return;
        }
        ownedSlot = acquired.slot;
      }
      if (streamOptions.signal.aborted || state.draining || state.closed) {
        await ownedSlot.release();
        return;
      }

      const heartbeatMs = streamOptions.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;
      const sessionCheckIntervalMs = Math.max(
        50,
        streamOptions.sessionCheckIntervalMs ?? defaultSessionCheckIntervalMs,
      );
      const lastSeq = parseNumericEventId(streamOptions.lastEventId);

      const { promise: closedPromise, resolve: resolveClosed } = Promise.withResolvers<void>();

      let closing = false;
      let writeChain = Promise.resolve();
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let sessionCheckTimer: ReturnType<typeof setInterval> | null = null;
      let sessionCheckInFlight = false;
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
        if (sessionCheckTimer) {
          clearInterval(sessionCheckTimer);
          sessionCheckTimer = null;
        }

        if (closeConnectionHandler) {
          activeConnections.delete(closeConnectionHandler);
          closeConnectionHandler = null;
        }

        if (ownedSlot) {
          const slotToRelease = ownedSlot;
          ownedSlot = null;
          await slotToRelease.release();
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
      const emittedEventIds = new Set<string>();
      let bufferingLive = true;
      const bufferedLive: WireRealtimeMessage[] = [];

      const deliverWireMessage = (wire: WireRealtimeMessage) => {
        if (streamOptions.canReceive && !streamOptions.canReceive(wire.event)) return;
        if (wire.eventId) {
          if (emittedEventIds.has(wire.eventId)) return;
          emittedEventIds.add(wire.eventId);
          // Bound dedup memory to recent IDs.
          if (emittedEventIds.size > replayMaxEventsPerChannel * 4) {
            const first = emittedEventIds.values().next().value;
            if (first !== undefined) emittedEventIds.delete(first);
          }
        }
        const { event } = wire;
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
            id: wire.eventId ?? randomUUID(),
            event: event.type,
            data: JSON.stringify(payload),
          });
          if (event.type === REALTIME_EVENT_TYPES.SESSION_REVOKED) {
            await cleanup();
          }
        });
      };

      const handleEvent: RealtimeEventListener = (wire) => {
        if (bufferingLive) {
          bufferedLive.push(wire);
          return;
        }
        deliverWireMessage(wire);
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
                // Control frame: omit `id` so clients preserve their numeric replay cursor
                // (`Last-Event-ID`) when reconnecting to a new replica after a rolling drain.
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
        // Subscribe BEFORE reading the replay buffer so live events arriving mid-replay are buffered
        // and deduplicated without gaps.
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

        const { currentSeq, missed } = await readReplayCursorAndMissedEvents(
          streamOptions.userId,
          streamOptions.sessionId,
          lastSeq,
        );

        if (closing) {
          return;
        }

        // When missed events are about to be replayed, keep the connected frame's cursor at lastSeq
        // (or omitted) so a mid-replay disconnect never skips unreplayed events; otherwise advance
        // the client's Last-Event-ID to the current sequence so subsequent disconnects replay cleanly.
        const connectedEventId =
          missed.length > 0
            ? lastSeq !== null
              ? String(lastSeq)
              : undefined
            : (currentSeq ?? "0");

        enqueueWrite(async () => {
          await stream.writeSSE({
            ...(connectedEventId !== undefined ? { id: connectedEventId } : {}),
            event: REALTIME_EVENT_TYPES.CONNECTED,
            data: JSON.stringify({
              sessionId: streamOptions.sessionId,
              userId: streamOptions.userId,
              connectedAt: new Date().toISOString(),
            }),
          });
        });

        for (const wire of missed) {
          deliverWireMessage(wire);
        }

        bufferingLive = false;
        while (bufferedLive.length > 0) {
          const next = bufferedLive.shift();
          if (next) deliverWireMessage(next);
        }

        heartbeatTimer = setInterval(() => {
          void ownedSlot?.renew();
          enqueueWrite(async () => {
            await stream.write(": keep-alive\n\n");
          });
        }, heartbeatMs);
        heartbeatTimer.unref?.();

        if (streamOptions.verifySessionActive) {
          const verifyActive = streamOptions.verifySessionActive;
          sessionCheckTimer = setInterval(() => {
            if (closing || sessionCheckInFlight) return;
            sessionCheckInFlight = true;
            void verifyActive()
              .then(async (active) => {
                if (!active && !closing) {
                  await cleanup();
                  if (!stream.closed) {
                    await stream.close().catch(() => undefined);
                  }
                }
              })
              .catch((err) => {
                logger.warn(
                  { scope: "sse-hub", sessionId: streamOptions.sessionId, err },
                  "[sse-hub] Periodic Session liveness check failed",
                );
              })
              .finally(() => {
                sessionCheckInFlight = false;
              });
          }, sessionCheckIntervalMs);
          sessionCheckTimer.unref?.();
        }

        await closedPromise;
        await writeChain.catch(() => undefined);
      } finally {
        await cleanup();
      }
    },

    getActiveConnectionCount() {
      return activeConnections.size;
    },

    getUserConnectionCount,
    getSubscribedChannelCount: replay.getSubscribedChannelCount,

    async drainStreams() {
      state.draining = true;
      const closeHandlers = Array.from(activeConnections);
      activeConnections.clear();
      await Promise.allSettled(closeHandlers.map((handler) => Promise.resolve().then(handler)));
    },

    async close() {
      if (state.closed) return;
      state.closed = true;

      const closeHandlers = Array.from(activeConnections);
      activeConnections.clear();
      replay.clearListeners();

      await Promise.allSettled(closeHandlers.map((handler) => Promise.resolve().then(handler)));
      await replay.quitSubscriber();
    },
  };
}
