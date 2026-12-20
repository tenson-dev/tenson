import { chat } from "@tanstack/ai";
import {
  createLanguageAdapter,
  createFallbackAdapter,
  type ModelCandidate,
  meteringMiddleware,
} from "@tenson/agent/server";
import { expect, it, vi } from "vitest";

async function stream(api: "anthropic" | "gemini", model: string, events: object[]) {
  const requests: Request[] = [];
  const adapter = createLanguageAdapter({
    model,
    api,
    baseURL: api === "anthropic" ? "https://vendor.test/v1" : "https://vendor.test/v1beta",
    apiKey: "managed",
    reasoningEffort: "high",
    async fetch(input, init) {
      requests.push(new Request(input, init));
      const body = events
        .map(
          (event) =>
            ("type" in event ? "event: " + event.type + "\n" : "") +
            "data: " +
            JSON.stringify(event) +
            "\n\n",
        )
        .join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const chunks = [];
  for await (const chunk of chat({
    adapter,
    debug: false,
    threadId: "test",
    stream: true,
    messages: [{ role: "user", content: "hi" }],
  }))
    chunks.push(chunk);
  expect(requests).toHaveLength(1);
  expect(chunks).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "REASONING_MESSAGE_CONTENT", delta: "think" }),
      expect.objectContaining({ type: "TEXT_MESSAGE_CONTENT", delta: "ok" }),
      expect.objectContaining({ type: "TOOL_CALL_START", toolCallName: "weather" }),
      expect.objectContaining({ type: "TOOL_CALL_ARGS", delta: '{"city":"Paris"}' }),
      expect.objectContaining({
        type: "RUN_FINISHED",
        usage: expect.objectContaining({ totalTokens: 12 }),
      }),
    ]),
  );
  return requests[0]!;
}

it("streams Anthropic Messages thinking, text, tool arguments and usage through the supplied fetch", async () => {
  const request = await stream("anthropic", "claude-sonnet-4-6", [
    {
      type: "message_start",
      message: {
        id: "msg1",
        type: "message",
        role: "assistant",
        content: [],
        model: "claude-sonnet-4-6",
        usage: { input_tokens: 7, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "think" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 1 },
    {
      type: "content_block_start",
      index: 2,
      content_block: { type: "tool_use", id: "tool1", name: "weather", input: {} },
    },
    {
      type: "content_block_delta",
      index: 2,
      delta: { type: "input_json_delta", partial_json: '{"city":"Paris"}' },
    },
    { type: "content_block_stop", index: 2 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
  expect(new URL(request.url).pathname).toBe("/v1/messages");
  expect(await request.json()).toMatchObject({
    stream: true,
    model: "claude-sonnet-4-6",
    thinking: { type: "adaptive" },
    output_config: { effort: "high" },
  });
});

it("streams Gemini thought parts, text, function calls and usage through the supplied fetch", async () => {
  const request = await stream("gemini", "gemini-2.5-flash", [
    { candidates: [{ content: { role: "model", parts: [{ thought: true, text: "think" }] } }] },
    {
      candidates: [
        {
          content: {
            role: "model",
            parts: [
              { text: "ok" },
              {
                functionCall: { name: "weather", args: { city: "Paris" } },
                thoughtSignature: "signature",
              },
            ],
          },
          finishReason: "STOP",
        },
      ],
      usageMetadata: {
        promptTokenCount: 7,
        candidatesTokenCount: 4,
        thoughtsTokenCount: 1,
        totalTokenCount: 12,
      },
    },
  ]);
  expect(request.url).toBe(
    "https://vendor.test/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
  );
  expect(await request.json()).toMatchObject({
    generationConfig: { thinkingConfig: { includeThoughts: true } },
    contents: [{ role: "user", parts: [{ text: "hi" }] }],
  });
});

it("rebuilds the request for the next protocol on network failure without reusing provider options", async () => {
  const requests: Request[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    requests.push(request);
    if (request.url.includes("/messages")) throw new TypeError("fetch failed");
    const event = {
      usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 4, totalTokenCount: 10 },
      candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
    };
    return new Response("data: " + JSON.stringify(event) + "\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  };
  function candidate(api: "anthropic" | "gemini", modelName: string): ModelCandidate {
    const reasoningEffort = api === "anthropic" ? "high" : null;
    return {
      api,
      modelName,
      modelId: api,
      pricing: {
        modelId: api,
        inputPricePerMillion: api === "gemini" ? 500000 : 1000000,
        outputPricePerMillion: 2000000,
      },
      connectionId: api,
      supportsVision: false,
      reasoningEffort,
      fetch: send,
      create: (fetch) =>
        createLanguageAdapter({
          model: modelName,
          api,
          apiKey: "managed",
          baseURL: api === "anthropic" ? "https://vendor.test/v1" : "https://other.test/v1beta",
          reasoningEffort,
          fetch,
        }),
    };
  }
  const adapter = createFallbackAdapter(
    candidate("anthropic", "claude-sonnet-4-6"),
    [candidate("gemini", "gemini-2.5-flash")],
    null,
  );
  const record = vi.fn();
  const { middleware } = await meteringMiddleware(
    { admit: async () => ({ status: 200 }), record },
    {
      userId: "owner",
      deptId: null,
      deptName: null,
      deptPath: null,
      isSuperAdmin: false,
      permissions: [],
      roleCodes: [],
      roleIds: [],
      dataScopes: [],
    },
    "copilot",
    undefined,
    undefined,
    adapter,
  );
  const answer = await chat({
    adapter,
    middleware: [middleware!],
    threadId: "switch",
    debug: false,
    stream: false,
    messages: [{ role: "user", content: "hi" }],
  });
  expect(answer.text).toBe("ok");
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      metricCode: "ai.tokens",
      estimatedCostMicroUsd: 11n,
      metadata: expect.objectContaining({ modelId: "gemini", inputPricePerMillion: 500000 }),
    }),
  );
  expect(requests).toHaveLength(2);
  expect(requests[1]!.url).toContain("other.test/v1beta/models/gemini-2.5-flash:");
  expect(await requests[1]!.json()).not.toHaveProperty("output_config");
});
