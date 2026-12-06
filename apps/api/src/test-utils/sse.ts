import { parseRealtimeEvent, type RealtimeEvent, type RealtimeEventType } from "@workspace/shared";
import { expect } from "vitest";

export interface ParsedSseChunk {
  event?: string;
  data?: string;
  id?: string;
  comment?: string;
}

/**
 * Stateful SSE frame reader preserving leftover chunk bytes across consecutive reads
 * so multi-event bursts arriving in a single TCP/stream chunk are never dropped.
 */
export class SseStreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async nextChunk(timeoutMs = 5_000): Promise<ParsedSseChunk> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const separatorIdx = this.buffer.indexOf("\n\n");
      if (separatorIdx !== -1) {
        const rawBlock = this.buffer.slice(0, separatorIdx);
        this.buffer = this.buffer.slice(separatorIdx + 2);
        const chunk: ParsedSseChunk = {};
        for (const rawLine of rawBlock.split("\n")) {
          const line = rawLine.replace(/\r$/, "");
          if (line.startsWith(":")) {
            chunk.comment = line.slice(1).trim();
          } else if (line.startsWith("event:")) {
            chunk.event = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            const piece = line.slice("data:".length).trimStart();
            chunk.data = chunk.data ? `${chunk.data}\n${piece}` : piece;
          } else if (line.startsWith("id:")) {
            chunk.id = line.slice("id:".length).trim();
          }
        }
        return chunk;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE frame (buffer=${JSON.stringify(this.buffer)})`);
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
      this.buffer += this.decoder.decode(result.value, { stream: true });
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
): Promise<TestSseStream> {
  const abortController = new AbortController();
  const response = await requestFn(path, { signal: abortController.signal });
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
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(await predicate()).toBe(true);
}
