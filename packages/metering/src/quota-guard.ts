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
  /** For measured monthly usage, check headroom on admission and debit the reported quantity later. */
  measured?: "admission" | "settlement";
}

export type QuotaDecision = { status: 200 | 402 } | { status: 429; retryAfter: number };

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
    quotas: readonly Quota[],
    usage: Pick<Usage, "quantity" | "costMicroUsd">,
  ): Promise<QuotaDecision | null> {
    const now = Date.now();
    const date = new Date(now);
    const nextMonth = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    const rules = quotas.map(({ id, period, limit, measured }) => {
      const duration = period === "minute" ? 60_000 : period === "day" ? 86_400_000 : 0;
      const key = duration ? `${id}:${period}` : `${id}:${period}:${nextMonth}`;
      return {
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
    const tx = client.multi();
    const reads = await Promise.all(
      rules.map(async (rule) => {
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
    let retryAfter = 0;
    for (const { duration, log, points, period, used, limit, measured } of reads) {
      if (!Number.isSafeInteger(used) || used < 0) {
        if (!(await stillCurrent())) return null;
        throw new Error("Invalid quota counter");
      }
      if (duration) {
        // Windows count invocations. Monthly budgets measure units or micro-USD.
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
        const debit = period === "monthCost" ? (usage.costMicroUsd ?? 0n) : usage.quantity;
        // A provider reports usage only after generation. Saturate the counter even
        // when that final bill crosses the limit; the ledger keeps the exact amount.
        const total = BigInt(used) + debit;
        if (measured === "admission") {
          if (used >= limit) return (await stillCurrent()) ? { status: 402 } : null;
          continue;
        }
        if (measured === "settlement" && total > BigInt(limit)) {
          tx.set(points, String(limit), "PX", nextMonth - now);
          continue;
        }
        if (total > BigInt(limit)) {
          return (await stillCurrent()) ? { status: 402 } : null;
        }
        tx.set(points, String(total), "PX", nextMonth - now);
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

  return {
    async consume(
      quotas: readonly Quota[],
      usage: Pick<Usage, "quantity" | "costMicroUsd">,
    ): Promise<QuotaDecision> {
      if (!quotas.length) return { status: 200 };
      if (usage.quantity < 0n || (usage.costMicroUsd ?? 0n) < 0n)
        throw new RangeError("Negative quota debit");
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
          const result = await attempt(connection, quotas, usage);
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
    },
    async close() {
      await pending;
      connection?.disconnect();
    },
  };
}
