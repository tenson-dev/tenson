import { parseRealtimeEnvelope, type RealtimeEnvelope } from "@tenson/shared";
import type { Redis } from "ioredis";

import { logger } from "../../lib/infra/observability";
import { REDIS_KEY_PREFIXES } from "../../lib/redis/namespaces";

export interface ReplayOptions {
  replayMaxEventsPerChannel?: number;
  replayTtlMs?: number;
}

export interface WireRealtimeMessage {
  readonly eventId: string | null;
  readonly event: RealtimeEnvelope;
}

export type RealtimeEventListener = (message: WireRealtimeMessage) => void;

export const DEFAULT_SSE_REPLAY_MAX_EVENTS_PER_CHANNEL = 100;
export const DEFAULT_SSE_REPLAY_TTL_MS = 15 * 60 * 1_000;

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

export function resolveReplayKeyPrefix(redis: Redis, channelPrefix?: string): string {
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

export function parseNumericEventId(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function createRealtimeReplay(
  redis: Redis,
  replayPrefix: string,
  options: ReplayOptions,
  state: { readonly closed: boolean },
) {
  const replaySeqKey = `${replayPrefix}seq`;
  const replayMaxEventsPerChannel = Math.max(
    1,
    options.replayMaxEventsPerChannel ?? DEFAULT_SSE_REPLAY_MAX_EVENTS_PER_CHANNEL,
  );
  const replayTtlMs = Math.max(1_000, options.replayTtlMs ?? DEFAULT_SSE_REPLAY_TTL_MS);

  let subscriber: Redis | null = null;
  let subscriberInitPromise: Promise<Redis> | null = null;

  const listenersByChannel = new Map<string, Set<RealtimeEventListener>>();
  const pendingSubscribes = new Map<string, Promise<void>>();

  function replayScopeKey(scope: "broadcast" | `user:${string}` | `session:${string}`): string {
    return `${replayPrefix}${scope}`;
  }

  async function ensureSubscriber(): Promise<Redis> {
    if (state.closed) {
      throw new Error("Realtime event hub is closed");
    }
    if (subscriber) {
      return subscriber;
    }
    if (!subscriberInitPromise) {
      subscriberInitPromise = Promise.resolve()
        .then(() => {
          if (state.closed) {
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
            if (!state.closed) {
              logger.error(
                {
                  scope: "sse-hub",
                  err: error,
                },
                "[sse-hub] Redis Pub/Sub subscriber error",
              );
            }
          });
          if (state.closed) {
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
  ): Promise<boolean> {
    if (state.closed || typeof redis.publish !== "function") {
      return false;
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
      return true;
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
      return false;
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

      if (channelsToUnsubscribe.length > 0 && subscriber && !state.closed) {
        await subscriber.unsubscribe(...channelsToUnsubscribe).catch(() => undefined);
      }
    };
  }

  return {
    publishToScope,
    subscribe,
    readReplayCursorAndMissedEvents,
    replayMaxEventsPerChannel,
    getSubscribedChannelCount: () => listenersByChannel.size,
    clearListeners() {
      listenersByChannel.clear();
    },
    async quitSubscriber() {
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
