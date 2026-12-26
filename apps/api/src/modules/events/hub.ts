import { randomUUID } from "node:crypto";

import {
  formatSessionRevocationMessage,
  parseRealtimeEnvelope,
  REALTIME_EVENT_TYPES,
  type RealtimeEnvelope,
} from "@tenson/shared";
import type { Locale } from "@tenson/shared/i18n";
import type { SSEStreamingApi } from "hono/streaming";
import type { Redis } from "ioredis";

import { createApiTranslator } from "../../lib/http/i18n";
import { logger } from "../../lib/infra/observability";
import { REDIS_KEY_PREFIXES } from "../../lib/redis/namespaces";

interface WireRealtimeMessage {
  readonly eventId: string | null;
  readonly event: RealtimeEnvelope;
}

type RealtimeEventListener = (message: WireRealtimeMessage) => void;

const DEFAULT_SSE_HEARTBEAT_MS = 25_000;
export const DEFAULT_SSE_MAX_CONNECTIONS_PER_USER = 5;
export const DEFAULT_SSE_MAX_GLOBAL_CONNECTIONS = 1_000;
export const DEFAULT_SSE_REPLAY_MAX_EVENTS_PER_CHANNEL = 100;
export const DEFAULT_SSE_REPLAY_TTL_MS = 15 * 60 * 1_000;
export const DEFAULT_SSE_SESSION_CHECK_INTERVAL_MS = 30_000;
const DEFAULT_SSE_CONNECTION_LEASE_TTL_MS = 75_000;

const PUSH_REPLAY_EVENT_LUA = `
redis.call("ZADD", KEYS[1], tonumber(ARGV[1]), ARGV[2])
local count = redis.call("ZCARD", KEYS[1])
local maxLen = tonumber(ARGV[3])
if count > maxLen then
  redis.call("ZREMRANGEBYRANK", KEYS[1], 0, count - maxLen - 1)
end
redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[4]))
return 1
`;

const ACQUIRE_SSE_SLOT_LUA = `
local globalKey = KEYS[1]
local userKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local expiresAtMs = tonumber(ARGV[2])
local maxGlobal = tonumber(ARGV[3])
local maxPerUser = tonumber(ARGV[4])
local connId = ARGV[5]
local ttlMs = tonumber(ARGV[6])

redis.call("ZREMRANGEBYSCORE", globalKey, "-inf", nowMs)
redis.call("ZREMRANGEBYSCORE", userKey, "-inf", nowMs)

if redis.call("ZCARD", globalKey) >= maxGlobal then
  return 1
end
if redis.call("ZCARD", userKey) >= maxPerUser then
  return 2
end

redis.call("ZADD", globalKey, expiresAtMs, connId)
redis.call("ZADD", userKey, expiresAtMs, connId)
redis.call("PEXPIRE", globalKey, ttlMs)
redis.call("PEXPIRE", userKey, ttlMs)
return 0
`;

const RENEW_SSE_SLOT_LUA = `
local globalKey = KEYS[1]
local userKey = KEYS[2]
local expiresAtMs = tonumber(ARGV[1])
local connId = ARGV[2]
local ttlMs = tonumber(ARGV[3])

redis.call("ZADD", globalKey, "XX", expiresAtMs, connId)
redis.call("ZADD", userKey, "XX", expiresAtMs, connId)
redis.call("PEXPIRE", globalKey, ttlMs)
redis.call("PEXPIRE", userKey, ttlMs)
return 1
`;

const RELEASE_SSE_SLOT_LUA = `
redis.call("ZREM", KEYS[1], ARGV[1])
redis.call("ZREM", KEYS[2], ARGV[1])
return 1
`;

export interface RealtimeChannelNames {
  readonly prefix: string;
  readonly broadcast: string;
  user: (userId: string) => string;
  session: (sessionId: string) => string;
}

export interface RealtimeConnectionSlot {
  release: () => Promise<void>;
  renew: () => Promise<void>;
}

export type AcquireRealtimeConnectionSlotResult =
  | { readonly ok: true; readonly slot: RealtimeConnectionSlot }
  | { readonly ok: false; readonly reason: "user_limit" | "global_limit" };

export function resolveDefaultEventChannelPrefix(redis: Redis): string {
  const dbIndex =
    typeof redis.options?.db === "number" && redis.options.db > 0 ? redis.options.db : 0;
  return dbIndex > 0 ? `sse:db${dbIndex}:` : "sse:";
}

function resolveReplayKeyPrefix(redis: Redis, channelPrefix?: string): string {
  if (channelPrefix && channelPrefix !== "sse:") {
    const normalized = channelPrefix.replace(/[^a-zA-Z0-9:_-]/g, "_").replace(/:+$/, "");
    return `${REDIS_KEY_PREFIXES.sseReplay}${normalized}:`;
  }
  const dbIndex =
    typeof redis.options?.db === "number" && redis.options.db > 0 ? redis.options.db : 0;
  return dbIndex > 0
    ? `${REDIS_KEY_PREFIXES.sseReplay}db${dbIndex}:`
    : REDIS_KEY_PREFIXES.sseReplay;
}

export function buildRealtimeChannelNames(prefix = "sse:"): RealtimeChannelNames {
  return {
    prefix,
    broadcast: `${prefix}broadcast`,
    user: (userId: string) => `${prefix}user:${userId}`,
    session: (sessionId: string) => `${prefix}session:${sessionId}`,
  };
}

function parseWireRealtimeMessage(rawJson: string): WireRealtimeMessage | null {
  const event = parseRealtimeEnvelope(rawJson);
  if (!event) return null;
  let eventId: string | null = null;
  try {
    const parsed = JSON.parse(rawJson) as { eventId?: unknown };
    if (typeof parsed.eventId === "string" && parsed.eventId.length > 0) {
      eventId = parsed.eventId;
    }
  } catch {
    // Already parsed inside parseRealtimeEnvelope
  }
  return { eventId, event };
}

function parseNumericEventId(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export interface AttachRealtimeStreamOptions {
  userId: string;
  sessionId: string;
  locale: Locale;
  signal: AbortSignal;
  heartbeatMs?: number;
  lastEventId?: string | null;
  slot?: RealtimeConnectionSlot;
  verifySessionActive?: () => Promise<boolean>;
  sessionCheckIntervalMs?: number;
}

export interface CreateRealtimeEventHubOptions {
  redis: Redis;
  /** Optional channel prefix override (defaults to `"sse:"` on DB 0, `"sse:db<N>:"` on isolated test DBs). */
  channelPrefix?: string;
  maxConnectionsPerUser?: number;
  maxGlobalConnections?: number;
  replayMaxEventsPerChannel?: number;
  replayTtlMs?: number;
  sessionCheckIntervalMs?: number;
}

export interface RealtimeEventHub {
  readonly channels: RealtimeChannelNames;
  publishBroadcast: (event: RealtimeEnvelope) => Promise<void>;
  publishToUser: (userId: string, event: RealtimeEnvelope) => Promise<void>;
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
  const replaySeqKey = `${replayPrefix}seq`;
  const maxConnectionsPerUser = Math.max(
    1,
    options.maxConnectionsPerUser ?? DEFAULT_SSE_MAX_CONNECTIONS_PER_USER,
  );
  const maxGlobalConnections = Math.max(
    1,
    options.maxGlobalConnections ?? DEFAULT_SSE_MAX_GLOBAL_CONNECTIONS,
  );
  const replayMaxEventsPerChannel = Math.max(
    1,
    options.replayMaxEventsPerChannel ?? DEFAULT_SSE_REPLAY_MAX_EVENTS_PER_CHANNEL,
  );
  const replayTtlMs = Math.max(1_000, options.replayTtlMs ?? DEFAULT_SSE_REPLAY_TTL_MS);
  const defaultSessionCheckIntervalMs = Math.max(
    50,
    options.sessionCheckIntervalMs ?? DEFAULT_SSE_SESSION_CHECK_INTERVAL_MS,
  );

  let subscriber: Redis | null = null;
  let subscriberInitPromise: Promise<Redis> | null = null;
  let draining = false;
  let closed = false;

  const listenersByChannel = new Map<string, Set<RealtimeEventListener>>();
  const pendingSubscribes = new Map<string, Promise<void>>();
  const activeConnections = new Set<() => void | Promise<void>>();
  const reservedSlotsByUser = new Map<string, number>();
  let totalReservedSlots = 0;

  const globalConnKey = `${replayPrefix}conn:global`;
  function userConnKey(userId: string): string {
    return `${replayPrefix}conn:user:${userId}`;
  }

  function replayScopeKey(scope: "broadcast" | `user:${string}` | `session:${string}`): string {
    return `${replayPrefix}${scope}`;
  }

  async function acquireConnectionSlot(
    userId: string,
  ): Promise<AcquireRealtimeConnectionSlotResult> {
    if (draining || closed) {
      return { ok: false, reason: "global_limit" };
    }
    const connId = randomUUID();
    const uKey = userConnKey(userId);
    const nowMs = Date.now();
    const leaseTtlMs = DEFAULT_SSE_CONNECTION_LEASE_TTL_MS;
    const expiresAtMs = nowMs + leaseTtlMs;

    const code = Number(
      await redis.eval(
        ACQUIRE_SSE_SLOT_LUA,
        2,
        globalConnKey,
        uKey,
        String(nowMs),
        String(expiresAtMs),
        String(maxGlobalConnections),
        String(maxConnectionsPerUser),
        connId,
        String(leaseTtlMs),
      ),
    );
    if (code === 1) {
      return { ok: false, reason: "global_limit" };
    }
    if (code === 2) {
      return { ok: false, reason: "user_limit" };
    }

    totalReservedSlots += 1;
    reservedSlotsByUser.set(userId, (reservedSlotsByUser.get(userId) ?? 0) + 1);
    let released = false;
    return {
      ok: true,
      slot: {
        async renew() {
          if (released || closed) return;
          const nextExpiresAt = Date.now() + leaseTtlMs;
          await redis
            .eval(
              RENEW_SSE_SLOT_LUA,
              2,
              globalConnKey,
              uKey,
              String(nextExpiresAt),
              connId,
              String(leaseTtlMs),
            )
            .catch(() => undefined);
        },
        async release() {
          if (released) return;
          released = true;
          totalReservedSlots = Math.max(0, totalReservedSlots - 1);
          const count = reservedSlotsByUser.get(userId) ?? 0;
          if (count <= 1) {
            reservedSlotsByUser.delete(userId);
          } else {
            reservedSlotsByUser.set(userId, count - 1);
          }
          await redis
            .eval(RELEASE_SSE_SLOT_LUA, 2, globalConnKey, uKey, connId)
            .catch(() => undefined);
        },
      },
    };
  }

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

            const wire = parseWireRealtimeMessage(message);
            if (!wire) return;

            for (const listener of Array.from(listeners)) {
              try {
                listener(wire);
              } catch (error) {
                logger.error(
                  {
                    scope: "sse-hub",
                    channel,
                    eventType: wire.event.type,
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

  async function publishToScope(
    channel: string,
    scope: "broadcast" | `user:${string}` | `session:${string}`,
    event: RealtimeEnvelope,
  ): Promise<void> {
    if (closed || typeof redis.publish !== "function") {
      return;
    }
    try {
      let seq: number | null = null;
      if (typeof redis.incr === "function") {
        try {
          seq = await redis.incr(replaySeqKey);
        } catch (err) {
          logger.warn(
            { scope: "sse-hub", channel, err },
            "[sse-hub] Failed to allocate SSE replay sequence id; publishing without replay buffer",
          );
        }
      }

      const wireJson =
        seq !== null ? JSON.stringify({ ...event, eventId: String(seq) }) : JSON.stringify(event);

      if (seq !== null && typeof redis.eval === "function") {
        await redis
          .eval(
            PUSH_REPLAY_EVENT_LUA,
            1,
            replayScopeKey(scope),
            String(seq),
            wireJson,
            String(replayMaxEventsPerChannel),
            String(replayTtlMs),
          )
          .catch((err) => {
            logger.warn(
              { scope: "sse-hub", channel, seq, err },
              "[sse-hub] Failed to buffer SSE event for Last-Event-ID replay",
            );
          });
      }

      await redis.publish(channel, wireJson);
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

  async function readReplayCursorAndMissedEvents(
    userId: string,
    sessionId: string,
    lastSeq: number | null,
  ): Promise<{ currentSeq: string | null; missed: WireRealtimeMessage[] }> {
    let currentSeq: string | null = null;
    if (typeof redis.get === "function") {
      try {
        const raw = await redis.get(replaySeqKey);
        if (raw !== null && /^\d+$/.test(raw)) {
          currentSeq = raw;
        }
      } catch {
        currentSeq = null;
      }
    }

    if (lastSeq === null || typeof redis.zrangebyscore !== "function") {
      return { currentSeq, missed: [] };
    }

    const keys = [
      replayScopeKey("broadcast"),
      replayScopeKey(`user:${userId}`),
      replayScopeKey(`session:${sessionId}`),
    ];
    const minScore = `(${lastSeq}`;
    const collected: Array<{ seq: number; wire: WireRealtimeMessage }> = [];

    try {
      const results = await Promise.all(
        keys.map((key) =>
          redis.zrangebyscore(key, minScore, "+inf", "LIMIT", 0, replayMaxEventsPerChannel),
        ),
      );
      for (const entries of results) {
        for (const entry of entries) {
          const wire = parseWireRealtimeMessage(entry);
          if (!wire) continue;
          const seq = parseNumericEventId(wire.eventId);
          if (seq === null || seq <= lastSeq) continue;
          collected.push({ seq, wire });
        }
      }
    } catch (error) {
      logger.warn(
        { scope: "sse-hub", userId, lastSeq, err: error },
        "[sse-hub] Failed to read Last-Event-ID replay buffer; continuing with live stream",
      );
      return { currentSeq, missed: [] };
    }

    collected.sort((a, b) => a.seq - b.seq);
    const deduped: WireRealtimeMessage[] = [];
    const seen = new Set<number>();
    for (const item of collected) {
      if (seen.has(item.seq)) continue;
      seen.add(item.seq);
      deduped.push(item.wire);
    }

    return { currentSeq, missed: deduped };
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
    acquireConnectionSlot,

    async publishBroadcast(event) {
      await publishToScope(channels.broadcast, "broadcast", event);
    },

    async publishToUser(userId, event) {
      if (!userId) return;
      await publishToScope(channels.user(userId), `user:${userId}`, event);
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
      if (streamOptions.signal.aborted || draining || closed) {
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

    getUserConnectionCount(userId: string) {
      return reservedSlotsByUser.get(userId) ?? 0;
    },

    getSubscribedChannelCount() {
      return listenersByChannel.size;
    },

    async drainStreams() {
      draining = true;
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
