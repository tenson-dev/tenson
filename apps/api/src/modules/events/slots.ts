import { randomUUID } from "node:crypto";

import type { Redis } from "ioredis";

import { logger } from "../../lib/infra/observability";

export interface ConnectionLimits {
  maxConnectionsPerUser?: number;
  maxGlobalConnections?: number;
}

export const DEFAULT_SSE_MAX_CONNECTIONS_PER_USER = 5;
export const DEFAULT_SSE_MAX_GLOBAL_CONNECTIONS = 1_000;
const DEFAULT_SSE_CONNECTION_LEASE_TTL_MS = 75_000;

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

export interface RealtimeConnectionSlot {
  release: () => Promise<void>;
  renew: () => Promise<void>;
}

export type AcquireRealtimeConnectionSlotResult =
  | { readonly ok: true; readonly slot: RealtimeConnectionSlot }
  | { readonly ok: false; readonly reason: "user_limit" | "global_limit" };

export function createConnectionSlots(
  redis: Redis,
  replayPrefix: string,
  options: ConnectionLimits,
  state: { readonly draining: boolean; readonly closed: boolean },
) {
  const maxConnectionsPerUser = Math.max(
    1,
    options.maxConnectionsPerUser ?? DEFAULT_SSE_MAX_CONNECTIONS_PER_USER,
  );
  const maxGlobalConnections = Math.max(
    1,
    options.maxGlobalConnections ?? DEFAULT_SSE_MAX_GLOBAL_CONNECTIONS,
  );
  const reservedSlotsByUser = new Map<string, number>();
  const globalConnKey = `${replayPrefix}conn:global`;
  function userConnKey(userId: string): string {
    return `${replayPrefix}conn:user:${userId}`;
  }

  async function acquireConnectionSlot(
    userId: string,
  ): Promise<AcquireRealtimeConnectionSlotResult> {
    if (state.draining || state.closed) {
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

    reservedSlotsByUser.set(userId, (reservedSlotsByUser.get(userId) ?? 0) + 1);
    let released = false;
    return {
      ok: true,
      slot: {
        async renew() {
          if (released || state.closed) return;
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
            .catch(() => {
              logger.warn(
                { scope: "sse-hub", operation: "renew" },
                "Failed to renew SSE connection slot",
              );
            });
        },
        async release() {
          if (released) return;
          released = true;
          const count = reservedSlotsByUser.get(userId) ?? 0;
          if (count <= 1) {
            reservedSlotsByUser.delete(userId);
          } else {
            reservedSlotsByUser.set(userId, count - 1);
          }
          await redis.eval(RELEASE_SSE_SLOT_LUA, 2, globalConnKey, uKey, connId).catch(() => {
            logger.warn(
              { scope: "sse-hub", operation: "release" },
              "Failed to release SSE connection slot",
            );
          });
        },
      },
    };
  }

  return {
    acquireConnectionSlot,
    getUserConnectionCount: (userId: string) => reservedSlotsByUser.get(userId) ?? 0,
  };
}
