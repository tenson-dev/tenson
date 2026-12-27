import { randomUUID } from "node:crypto";

import type { Redis } from "ioredis";
import { RateLimiterRedis } from "rate-limiter-flexible";

import type { Usage } from "./meter";

export const QUOTA_PERIODS = ["minute", "day", "month", "monthCost"] as const;
export const QUOTA_SCOPES = ["global", "dept", "user", "agent"] as const;

export interface Quota {
  id: number;
  period: (typeof QUOTA_PERIODS)[number];
  limit: number;
  // Capacity persists until release. A locked durable balance can reconcile Redis before an adjustment.
  capacity?: { used?: bigint };
  /** Check headroom on admission and debit the provider's reported usage at settlement. */
  measured?: "admission" | "settlement";
}

type Amount = Pick<Usage, "quantity" | "costMicroUsd">;
type Adjustment = Amount & { budgetAt?: number };
type QuotaTarget = Omit<Quota, "limit"> & { limit?: number };

export type QuotaDecision = { status: 200 | 402 } | { status: 429; retryAfter: number };

type WindowRule = Pick<Quota, "limit" | "measured"> & {
  log: string;
  points: string;
  duration: number;
};

// Keep one entry per settlement, not per token. The running total includes expired
// entries until the next settlement prunes them in the same watched transaction.
async function readMeasuredWindow(client: Redis, rule: WindowRule, now: number) {
  const { log, points, duration, limit, measured } = rule;
  const cutoff = now - duration;
  const [balance, expired] = await Promise.all([
    client.get(points),
    client.zrangebyscore(log, "-inf", cutoff),
  ]);
  const weight = (entry: string) => BigInt(entry.slice(0, entry.indexOf(":")));
  const expiredSum = expired.reduce((sum, entry) => sum + weight(entry), 0n);
  const used = balance === null ? 0n : BigInt(balance) - expiredSum;
  const window = { ...rule, used, retryAfter: 0 };
  if (measured === "settlement" || used < limit) return window;

  // A single expiry need not free enough tokens after a large final response.
  let remaining = used;
  const batchSize = 128;
  for (let start = expired.length; ; start += batchSize) {
    const entries = await client.zrange(log, start, start + batchSize - 1, "WITHSCORES");
    for (let i = 0; i < entries.length; i += 2) {
      remaining -= weight(entries[i]!);
      if (remaining < limit) {
        return { ...window, retryAfter: Math.ceil((Number(entries[i + 1]) - cutoff) / 1000) };
      }
    }
    if (entries.length < batchSize * 2) break;
  }
  return { ...window, retryAfter: duration / 1000 };
}

// RateLimiterRedis.consume uses fixed windows and charges rejected attempts. Read its
// counters on a separate connection (get uses MULTI), then commit all debits in one EXEC.
export function createQuotaGuard(redis: Redis, prefix: string) {
  const counters = new RateLimiterRedis({
    storeClient: redis,
    keyPrefix: `${prefix}points`,
    points: Number.MAX_SAFE_INTEGER,
    duration: 0,
  });
  let connection: Redis | undefined;
  let pending = Promise.resolve();

  async function attempt(
    client: Redis,
    quotas: readonly QuotaTarget[],
    usage: Adjustment,
    release: boolean,
  ): Promise<QuotaDecision | null> {
    const now = Date.now();
    const date = new Date(release ? (usage.budgetAt ?? now) : now);
    const nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    const rules = quotas.map(({ id, period, limit = 0, capacity, measured }) => {
      const duration = period === "minute" ? 60_000 : period === "day" ? 86_400_000 : 0;
      const key = duration
        ? `${id}:${period}${measured ? ":measured" : ""}`
        : capacity
          ? `${id}:capacity`
          : `${id}:${period}:${nextMonth}`;
      return {
        capacity,
        duration,
        measured,
        key,
        limit,
        period,
        points: counters.getKey(key),
        log: `${prefix}window:${key}`,
      };
    });
    await client.watch(
      ...rules.flatMap((rule) => (rule.duration ? [rule.points, rule.log] : [rule.points])),
    );
    const reads = await Promise.all(
      rules.map(async (rule) => {
        if (rule.duration && rule.measured) return readMeasuredWindow(client, rule, now);
        if (rule.capacity?.used !== undefined) return { ...rule, used: Number(rule.capacity.used) };
        const [state, expired] = await Promise.all([
          counters.get(rule.key),
          rule.duration ? client.zcount(rule.log, "-inf", now - rule.duration) : 0,
        ]);
        const used = state ? state.consumedPoints - expired : 0;
        return { ...rule, used };
      }),
    );
    // A competing EXEC may have landed between the two reads. Check WATCH even
    // for denials, without committing any of the candidate debits.
    const stillCurrent = async () => (await client.multi().ping().exec()) !== null;
    for (const { used } of reads) {
      if (typeof used === "bigint" ? used < 0n : !Number.isSafeInteger(used) || used < 0) {
        if (!(await stillCurrent())) return null;
        throw new Error("Invalid quota counter");
      }
    }
    const tx = client.multi();
    let retryAfter = 0;
    for (const read of reads) {
      if ("retryAfter" in read) {
        const { duration, log, points, measured, used } = read;
        if (measured === "settlement" && usage.quantity > 0n) {
          tx.zremrangebyscore(log, "-inf", now - duration)
            .zadd(log, now, `${usage.quantity}:${randomUUID()}`)
            .pexpire(log, duration)
            .set(points, String(used + usage.quantity), "PX", duration);
        }
        retryAfter = Math.max(retryAfter, read.retryAfter);
        continue;
      }
      const { duration, log, points, period, used, limit, capacity, measured } = read;
      if (duration) {
        // Unmeasured windows count invocations, even for row and storage quotas.
        const cutoff = now - duration;
        if (used >= limit) {
          const [, score] = await client.zrangebyscore(
            log,
            `(${cutoff}`,
            "+inf",
            "WITHSCORES",
            "LIMIT",
            used - limit,
            1,
          );
          retryAfter = Math.max(retryAfter, Math.ceil((Number(score ?? now) - cutoff) / 1000));
        }
        tx.zremrangebyscore(log, "-inf", cutoff)
          .zadd(log, now, randomUUID())
          .pexpire(log, duration);
        tx.set(points, used + 1, "PX", duration);
      } else {
        // A late settlement must never credit a different UTC month.
        if (release && !capacity && now >= nextMonth) continue;
        const amount = period === "monthCost" ? (usage.costMicroUsd ?? 0n) : usage.quantity;
        // A provider reports usage only after generation. Saturate the counter even
        // when that final bill crosses the limit; the ledger keeps the exact amount.
        const total = BigInt(used) + (release ? -amount : amount);
        if (!release && measured === "admission") {
          if (used >= limit) return (await stillCurrent()) ? { status: 402 } : null;
          continue;
        }
        if (!release && measured === "settlement" && total > BigInt(limit)) {
          tx.set(points, String(limit), "PX", nextMonth - now);
          continue;
        }
        if (!release && total > BigInt(limit)) {
          return (await stillCurrent()) ? { status: 402 } : null;
        }
        const balance = String(total < 0n ? 0n : total);
        if (capacity) tx.set(points, balance);
        else tx.set(points, balance, "PX", nextMonth - now);
      }
    }
    if (retryAfter) {
      return (await stillCurrent()) ? { status: 429, retryAfter } : null;
    }
    const result = await tx.exec();
    if (!result) return null;
    for (const [error] of result) if (error) throw error;
    return { status: 200 };
  }

  async function apply(
    quotas: readonly QuotaTarget[],
    usage: Adjustment,
    release: boolean,
  ): Promise<QuotaDecision> {
    if (usage.quantity < 0n || (usage.costMicroUsd ?? 0n) < 0n)
      throw new RangeError("Negative quota amount");
    if (!quotas.length) return { status: 200 };
    // WATCH is connection-local. Never let a reconnect silently discard a watch.
    const previous = pending;
    const { promise, resolve } = Promise.withResolvers<void>();
    pending = promise;
    await previous;
    try {
      connection ??= redis.duplicate({
        retryStrategy: () => null,
        enableOfflineQueue: true,
        maxRetriesPerRequest: 0,
      });
      for (let retry = 0; retry < 64; retry++) {
        const result = await attempt(connection, quotas, usage, release);
        if (result) return result;
      }
      throw new Error("Quota counters are busy");
    } catch (error) {
      connection?.disconnect();
      connection = undefined;
      throw error;
    } finally {
      resolve();
    }
  }

  return {
    consume(quotas: readonly Quota[], usage: Amount) {
      return apply(quotas, usage, false);
    },
    async release(quotas: readonly QuotaTarget[], usage: Adjustment) {
      // A credit returns units, not an invocation in a sliding window.
      await apply(
        quotas.filter(({ period }) => period === "month" || period === "monthCost"),
        usage,
        true,
      );
    },
    async close() {
      await pending;
      connection?.disconnect();
      connection = undefined;
    },
  };
}
