import { chat } from "@tenson/agent/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { agentAdapter } from "../../../src/modules/agent/models/runtime";

interface RecordedRequest {
  url: string;
  body: Record<string, unknown>;
}

const RESPONSES_SSE =
  'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}\n\n';

const CHAT_COMPLETIONS_SSE =
  'data: {"id":"chatcmpl_1","object":"chat.completion.chunk","created":0,"model":"gpt-6-luna","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

function stubProviderFetch(sseBody: string) {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.text()
            : "{}";
      requests.push({ url, body: JSON.parse(rawBody) as Record<string, unknown> });
      return new Response(sseBody, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }),
  );
  return requests;
}

async function drainChat(adapter: ReturnType<typeof agentAdapter>) {
  for await (const _chunk of chat({
    adapter,
    threadId: "test-thread",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })) {
    // Consume stream until completion.
  }
}

describe("agentAdapter", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("encodes inline PDFs on compatible Responses and rejects unverified handles before transport", async () => {
    const requests = stubProviderFetch(RESPONSES_SSE);
    const bytes = Buffer.from("%PDF-1.4\n").toString("base64");
    async function document(api: "responses" | "chat-completions", source: "file" | "data") {
      const adapter = agentAdapter({
        fetch: globalThis.fetch,
        model: "gpt-4.1",
        baseURL: "https://provider.test/v1",
        apiKey: "test-key",
        api,
        reasoningEffort: null,
      });
      const events = [];
      for await (const chunk of chat({
        adapter,
        threadId: "test-thread",
        stream: true,
        debug: false,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", content: "Read this PDF" },
              {
                type: "document",
                metadata: { filename: "attachment.pdf" },
                source:
                  source === "file"
                    ? { type: "file", provider: "openai", value: "file-remote" }
                    : { type: "data", mimeType: "application/pdf", value: bytes },
              },
            ],
          },
        ],
      }))
        events.push(chunk.type);
      return events;
    }
    expect(await document("responses", "data")).toContain("RUN_FINISHED");
    expect(JSON.stringify(requests[0]?.body)).toContain(
      '"file_data":"data:application/pdf;base64,' + bytes + '"',
    );
    expect(JSON.stringify(requests[0]?.body)).toContain('"filename":"attachment.pdf"');
    expect(await document("chat-completions", "data")).toContain("RUN_ERROR");
    for (const api of ["responses", "chat-completions"] as const)
      await expect(document(api, "file")).rejects.toThrow(/file-handle/);
    expect(requests).toHaveLength(1);
  });

  it("uses the Responses API without injecting reasoning options", async () => {
    const requests = stubProviderFetch(RESPONSES_SSE);
    const adapter = agentAdapter({
      fetch: globalThis.fetch,
      baseURL: "https://provider.test/v1",
      apiKey: "test-key",
      model: "gpt-6-luna",
      api: "responses",
      reasoningEffort: null,
    });

    await drainChat(adapter);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://provider.test/v1/responses");
    expect(requests[0]!.body.model).toBe("gpt-6-luna");
    expect(requests[0]!.body).not.toHaveProperty("reasoning");
    expect(requests[0]!.body).not.toHaveProperty("reasoning_effort");
  });

  it("sends reasoning.effort on the Responses API when reasoningEffort is configured", async () => {
    const requests = stubProviderFetch(RESPONSES_SSE);
    const adapter = agentAdapter({
      fetch: globalThis.fetch,
      baseURL: "https://provider.test/v1",
      apiKey: "test-key",
      model: "gpt-6-luna",
      api: "responses",
      reasoningEffort: "low",
    });

    await drainChat(adapter);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://provider.test/v1/responses");
    expect(requests[0]!.body.reasoning).toEqual({ effort: "low" });
    expect(requests[0]!.body).not.toHaveProperty("reasoning_effort");
  });

  it("targets Chat Completions without reasoning_effort when reasoningEffort is omitted", async () => {
    const requests = stubProviderFetch(CHAT_COMPLETIONS_SSE);
    const adapter = agentAdapter({
      fetch: globalThis.fetch,
      baseURL: "https://provider.test/v1",
      apiKey: "test-key",
      model: "gpt-6-luna",
      api: "chat-completions",
      reasoningEffort: null,
    });

    await drainChat(adapter);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://provider.test/v1/chat/completions");
    expect(requests[0]!.body).not.toHaveProperty("reasoning");
    expect(requests[0]!.body).not.toHaveProperty("reasoning_effort");
  });

  it("sends reasoning_effort on Chat Completions when reasoningEffort is configured", async () => {
    const requests = stubProviderFetch(CHAT_COMPLETIONS_SSE);
    const adapter = agentAdapter({
      fetch: globalThis.fetch,
      baseURL: "https://provider.test/v1",
      apiKey: "test-key",
      model: "gpt-6-luna",
      api: "chat-completions",
      reasoningEffort: "none",
    });

    await drainChat(adapter);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://provider.test/v1/chat/completions");
    expect(requests[0]!.body.reasoning_effort).toBe("none");
    expect(requests[0]!.body).not.toHaveProperty("reasoning");
  });
});
