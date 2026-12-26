import { createHash, randomUUID } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import { setTimeout as wait } from "node:timers/promises";

import {
  RUN_CANCEL_REASON,
  toServerSentEventsResponse,
  type StreamChunk,
  type StreamDurability,
} from "@tanstack/ai";
import type { RunRecord } from "@tanstack/ai-persistence";
import { defineLock } from "@tanstack/ai/locks";
import type { Redis } from "ioredis";

import type { StoreOptions } from "../persistence/persistence";

export class ThreadBusyError extends Error {}
export const RUN_DEADLINE_MS = 300_000;
export const THREAD_LEASE_SECONDS = 330;

// The producer deadline is shorter than its lease. WATCH is connection-local;
// sharing a client here could release the next owner's lease after expiry.
export function threadLocks(
  redis: Redis,
  prefix: string,
  signal: AbortSignal,
  onError?: (cause: unknown) => void,
  deadlineMs = RUN_DEADLINE_MS,
) {
  const leaseSeconds = Math.max(THREAD_LEASE_SECONDS, Math.ceil(deadlineMs / 1000) + 30);
  return defineLock({
    async withLock(key, fn) {
      const token = randomUUID();
      const lock = `${prefix}lock:${key}`;
      const deadline = AbortSignal.timeout(5000);
      while (!(await redis.set(lock, token, "EX", leaseSeconds, "NX"))) {
        if (deadline.aborted) throw new ThreadBusyError();
        await wait(50, undefined, { signal });
      }
      try {
        signal.throwIfAborted();
        return await fn(AbortSignal.any([signal, AbortSignal.timeout(deadlineMs)]));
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

type Run = Pick<RunRecord, "runId" | "startedAt">;
type Owner = StoreOptions["owner"];
type Respond = (response: Response) => void;

// Replay logs and cancellation markers can outlive a deleted thread. Bind them
// and local Stop to the same Agent Run, even when the thread ID is reused.
function streamKey(
  prefix: string,
  { userId, apiKeyId, agentId }: Owner,
  { runId, startedAt }: Run,
) {
  const hash = createHash("sha256")
    .update(JSON.stringify([userId, apiKeyId, agentId, runId, startedAt]))
    .digest("hex");
  return `${prefix}stream:${hash}`;
}

export async function isAgentRunCancelled(redis: Redis, prefix: string, owner: Owner, run: Run) {
  return !!(await redis.exists(streamKey(prefix, owner, run) + ":cancel"));
}

// A producer can fail before the SDK has opened its durability log. Make an
// empty replay finite as well, without adding a second terminal marker.
export async function finishDelivery(redis: Redis, prefix: string, owner: Owner, run: Run) {
  const key = streamKey(prefix, owner, run);
  if ((await redis.lindex(key, -1)) !== "end")
    await redis.multi().rpush(key, "end").expire(key, 600).exec();
}

export function createStreamDelivery(redis: Redis, prefix: string) {
  const shutdown = new AbortController();
  const tasks = new Set<Promise<void>>();
  const controllers = new Map<string, AbortController>();

  function trackTask() {
    const { promise, resolve } = Promise.withResolvers<void>();
    tasks.add(promise);
    return () => {
      tasks.delete(promise);
      resolve();
    };
  }

  return {
    get closed() {
      return shutdown.signal.aborted;
    },
    start(request: Request, run: (signal: AbortSignal, respond: Respond) => Promise<void>) {
      // Durable clients stop explicitly. A page refresh only detaches their reader.
      const signal =
        request.headers.get("X-Agent-Delivery") === "durable"
          ? shutdown.signal
          : AbortSignal.any([request.signal, shutdown.signal]);
      const reply = Promise.withResolvers<Response>();
      // Sending the HTTP response precedes final persistence and thread lock release.
      const task = run(signal, reply.resolve);
      const done = trackTask();
      void task.catch(reply.reject).finally(done);
      return reply.promise;
    },
    background(run: (signal: AbortSignal) => Promise<void>) {
      const done = trackTask();
      void run(shutdown.signal).finally(done);
    },
    open(owner: Owner, run: Run, lease: AbortSignal) {
      const key = streamKey(prefix, owner, run);
      const controller = new AbortController();
      const abort = () => controller.abort(lease.reason);
      const timer = setInterval(() => {
        void redis.exists(`${key}:cancel`).then(
          (cancel) => {
            if (cancel) controller.abort(RUN_CANCEL_REASON);
          },
          () => controller.abort(),
        );
      }, 250);
      lease.addEventListener("abort", abort, { once: true });
      controllers.set(key, controller);
      return {
        controller,
        send(stream: AsyncIterable<StreamChunk>, respond: Respond, transcribing?: () => boolean) {
          // Cancellation must stop inference immediately. The durability pump
          // still needs to drain the pending transcription's last snapshot.
          const transport = new AbortController();
          const stop = () => {
            if (!transcribing?.()) transport.abort(controller.signal.reason);
          };
          if (controller.signal.aborted) stop();
          else controller.signal.addEventListener("abort", stop, { once: true });
          const finished = Promise.withResolvers<void>();
          respond(
            toServerSentEventsResponse(stream, {
              abortController: transport,
              durability: { adapter: deliveryLog(redis, key, null, finished.resolve) },
            }),
          );
          return finished.promise;
        },
        close() {
          clearInterval(timer);
          controllers.delete(key);
          lease.removeEventListener("abort", abort);
        },
      };
    },
    replay(owner: Owner, run: Run, offset: string, signal: AbortSignal) {
      // Stop both the Redis poll and the SSE pump. A slow reader can be suspended
      // between yields while waiting for the browser to request its next frame.
      const stop = AbortSignal.any([signal, shutdown.signal]);
      if (stop.aborted) return new Response(null, { status: 503 });
      const controller = new AbortController();
      const abort = () => controller.abort(stop.reason);
      stop.addEventListener("abort", abort, { once: true });
      const done = trackTask();
      const log = deliveryLog(redis, streamKey(prefix, owner, run), offset, () => {
        stop.removeEventListener("abort", abort);
        done();
      });
      return toServerSentEventsResponse(ReadableStream.from([]), {
        abortController: controller,
        durability: { adapter: log },
      });
    },
    async cancel(owner: Owner, run: Run) {
      const key = streamKey(prefix, owner, run);
      controllers.get(key)?.abort(RUN_CANCEL_REASON);
      await redis.set(`${key}:cancel`, "1", "EX", THREAD_LEASE_SECONDS);
    },
    close: async () => {
      shutdown.abort();
      while (tasks.size) await Promise.all(tasks);
    },
  };
}

// Offsets are list positions, not run ids. The final marker and chunks expire together.
function deliveryLog(
  redis: Redis,
  key: string,
  offset: string | null,
  onClose: () => void,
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
      try {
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
      } finally {
        onClose();
      }
    },
    async snapshot() {
      return (await readFrom(0)).entries;
    },
    async close() {
      try {
        await redis.multi().rpush(key, "end").expire(key, 600).exec();
      } finally {
        onClose();
      }
    },
  };
}
