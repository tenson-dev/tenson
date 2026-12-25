import { setTimeout as delay } from "node:timers/promises";

import { parseRealtimeEvent, type RealtimeEvent, type RealtimeEventType } from "@tenson/shared";
import { createParser } from "eventsource-parser";
import { expect } from "vitest";

export interface ParsedSseChunk {
  event?: string;
  data?: string;
  id?: string;
  comment?: string;
}

/**
 * Queue events and heartbeat comments in wire order across consecutive reads
 * so multi-event bursts arriving in a single TCP/stream chunk are never dropped.
 */
export class SseStreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private readonly pending: ParsedSseChunk[] = [];
  private readonly parser = createParser({
    onEvent: (event) => this.pending.push(event),
    onComment: (comment) => this.pending.push({ comment }),
  });

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async nextChunk(timeoutMs = 5_000): Promise<ParsedSseChunk> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const chunk = this.pending.shift();
      if (chunk) return chunk;

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error("Timed out waiting for SSE frame");
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        this.reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Timed out reading SSE stream")), remaining);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (result.done) {
        throw new Error("SSE stream ended unexpectedly");
      }
      this.parser.feed(this.decoder.decode(result.value, { stream: true }));
    }
  }

  async nextEvent(expectedEventType: string, timeoutMs = 5_000): Promise<ParsedSseChunk> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE event "${expectedEventType}"`);
      }
      const chunk = await this.nextChunk(remaining);
      if (chunk.event === expectedEventType) {
        return chunk;
      }
    }
  }

  async nextRealtimeEvent<T extends RealtimeEventType>(
    expectedEventType: T,
    timeoutMs = 5_000,
  ): Promise<Extract<RealtimeEvent, { type: T }>> {
    const chunk = await this.nextEvent(expectedEventType, timeoutMs);
    const parsed = parseRealtimeEvent(chunk.event ?? "", chunk.data ?? "");
    if (!parsed || parsed.type !== expectedEventType) {
      throw new Error(
        `Failed to parse SSE event "${expectedEventType}" from payload=${JSON.stringify(chunk.data)}`,
      );
    }
    return parsed as Extract<RealtimeEvent, { type: T }>;
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

export interface TestSseStream {
  readonly response: Response;
  readonly reader: SseStreamReader;
  nextChunk: (timeoutMs?: number) => Promise<ParsedSseChunk>;
  nextEvent: (expectedEventType: string, timeoutMs?: number) => Promise<ParsedSseChunk>;
  nextRealtimeEvent: <T extends RealtimeEventType>(
    expectedEventType: T,
    timeoutMs?: number,
  ) => Promise<Extract<RealtimeEvent, { type: T }>>;
  close: () => Promise<void>;
}

export async function openTestSseStream(
  requestFn: (path: string, init?: RequestInit) => Promise<Response>,
  path = "/api/events/stream",
  headers?: RequestInit["headers"],
): Promise<TestSseStream> {
  const abortController = new AbortController();
  const response = await requestFn(path, { signal: abortController.signal, headers });
  expect(response.status).toBe(200);
  if (!response.body) {
    throw new Error(`Expected readable SSE stream body from ${path}`);
  }
  const reader = new SseStreamReader(response.body);

  return {
    response,
    reader,
    nextChunk: (timeoutMs) => reader.nextChunk(timeoutMs),
    nextEvent: (expectedEventType, timeoutMs) => reader.nextEvent(expectedEventType, timeoutMs),
    nextRealtimeEvent: (expectedEventType, timeoutMs) =>
      reader.nextRealtimeEvent(expectedEventType, timeoutMs),
    async close() {
      abortController.abort();
      await reader.cancel();
    },
  };
}

export async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(intervalMs);
  }
  expect(await predicate()).toBe(true);
}
