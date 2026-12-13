import { expect, it } from "vitest";

import { SseStreamReader } from "../../support/sse";

it.each(["\n", "\r\n", "\r"])(
  "preserves heartbeats and consecutive SSE events across chunks with %j line endings",
  async (newline) => {
    const bytes = new TextEncoder().encode(
      [
        ": keep-alive",
        "",
        "event: update",
        "id: 42",
        "data: 中文",
        "data:   detail",
        "",
        "data: next",
        "",
        "",
      ].join(newline),
    );
    // Split inside the first UTF-8 character of 中文. Both events finish in the next read.
    const split = bytes.indexOf(0xe4) + 1;
    const reader = new SseStreamReader(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          controller.close();
        },
      }),
    );
    expect(await reader.nextChunk()).toEqual({ comment: "keep-alive" });
    expect(await reader.nextChunk()).toEqual({ event: "update", id: "42", data: "中文\n  detail" });
    expect(await reader.nextChunk()).toMatchObject({ data: "next" });
  },
);
