import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import type { StreamChunk, StreamDurability } from "@tanstack/ai";
import { defineLock } from "@tanstack/ai/locks";
import type { Redis } from "ioredis";

export class ThreadBusyError extends Error {}

// The producer deadline is shorter than its lease. WATCH is connection-local;
// sharing a client here could release the next owner's lease after expiry.
export function threadLocks(
  redis: Redis,
  prefix: string,
  signal: AbortSignal,
  onError?: (cause: unknown) => void,
) {
  return defineLock({
    async withLock(key, fn) {
      const token = randomUUID();
      const lock = `${prefix}lock:${key}`;
      const deadline = AbortSignal.timeout(5000);
      while (!(await redis.set(lock, token, "EX", 330, "NX"))) {
        if (deadline.aborted) throw new ThreadBusyError();
        await wait(50, undefined, { signal });
      }
      try {
        signal.throwIfAborted();
        return await fn(AbortSignal.any([signal, AbortSignal.timeout(300000)]));
      } finally {
        let client: Redis | undefined;
        try {
          client = redis.duplicate({ retryStrategy: () => null });
          await client.watch(lock);
          if ((await client.get(lock)) === token) await client.multi().del(lock).exec();
        } catch (error) {
          // The lease will expire even if Redis is unavailable during release.
          onError?.(error);
        } finally {
          client?.disconnect();
        }
      }
    },
  });
}

// Offsets are list positions, not run ids. The final marker and chunks expire together.
export function deliveryLog(
  redis: Redis,
  key: string,
  offset: string | null,
  onClose?: () => void,
): StreamDurability {
  async function readFrom(start: number, stop = -1) {
    const raw = await redis.lrange(key, start, stop);
    const done = raw.at(-1) === "end";
    if (done) raw.pop();
    return {
      done,
      entries: raw.map((item, i) => ({
        offset: String(start + i),
        chunk: JSON.parse(item) as StreamChunk,
      })),
    };
  }
  return {
    resumeFrom: () => offset,
    async append(chunks) {
      if (!chunks.length) return [];
      const result = await redis
        .multi()
        .rpush(key, ...chunks.map((c) => JSON.stringify(c)))
        .expire(key, 600)
        .exec();
      const end = result?.[0]?.[1];
      if (typeof end !== "number") throw new Error("Could not append chat stream");
      return chunks.map((_, i) => String(end - chunks.length + i));
    },
    async *read(cursor, signal) {
      // A GET may race the first durability batch (especially on a slow provider).
      const initialWait = AbortSignal.timeout(5000);
      let start = Number(cursor) + 1;
      while (!signal?.aborted) {
        const { done, entries } = await readFrom(start, start + 127);
        yield* entries;
        if (done) return;
        if (!entries.length) {
          const tail = await redis.lindex(key, -1);
          if (tail === "end" && start >= (await redis.llen(key))) return;
          if (tail === null && initialWait.aborted) return;
        }
        start += entries.length;
        if (entries.length < 128) await wait(50, undefined, { signal });
      }
    },
    async snapshot() {
      return (await readFrom(0)).entries;
    },
    async close() {
      try {
        await redis.multi().rpush(key, "end").expire(key, 600).exec();
      } finally {
        onClose?.();
      }
    },
  };
}
