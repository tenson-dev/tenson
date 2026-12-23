import type * as dns from "node:dns/promises";
import {
  createServer,
  type RequestOptions,
  type IncomingMessage,
  type RequestListener,
} from "node:http";
import type * as https from "node:https";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createApiTestHarness, type ApiTestHarness, type TestSession } from "../support/harness";
import { SseStreamReader } from "../support/sse";

const path = "/api/agents/models";
const messages = [
  { role: "user", content: "One" },
  { role: "assistant", content: "Two" },
  { role: "user", content: "Next?" },
];
let h: ApiTestHarness;
let admin: TestSession;
let gateway: (...args: Parameters<RequestListener>) => void | Promise<void>;
const server = createServer((req, res) => {
  void gateway(req, res);
});
let host: string;
let endpoint: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  h = await createApiTestHarness({ seed: true, agent: {}, modelAllowedHosts: [host] });
  admin = await h.signIn("admin", "Admin123!");
  endpoint = await register("demo");
});
afterAll(async () => {
  server.closeAllConnections();
  await server[Symbol.asyncDispose]();
  await h.dispose();
});
async function register(
  name: string,
  provider = "custom",
  baseUrl = "http://" + host + "/v1",
  type = "llm",
) {
  const saved = await admin.json(path, "POST", {
    name,
    type,
    displayName: "",
    enabled: true,
    connection: { name, provider, baseUrl, accountId: "", gatewayId: "", apiKey: "debug-secret" },
  });
  expect(saved.status).toBe(201);
  return path + "/" + ((await saved.json()) as { id: string }).id + "/debug/stream";
}

function frame(data: object) {
  return "data: " + JSON.stringify(data) + "\n\n";
}
function delta(value: object, finish_reason: string | null = null) {
  return frame({
    id: "chatcmpl_1",
    object: "chat.completion.chunk",
    created: 1,
    model: "demo",
    choices: [{ index: 0, delta: value, finish_reason }],
  });
}

it("streams reasoning before text and times generation from the first nonempty delta", async () => {
  const sent = Promise.withResolvers<unknown>();
  const resume = Promise.withResolvers<void>();
  gateway = async (req, res) => {
    sent.resolve({ url: req.url, auth: req.headers.authorization, body: await json(req) });
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(delta({ role: "assistant", content: "" }));
    await delay(40);
    res.write(delta({ reasoning_content: "thinking" }));
    await resume.promise;
    res.write(delta({ content: "Three" }));
    res.end(
      delta({}, "stop") +
        frame({
          id: "chatcmpl_1",
          object: "chat.completion.chunk",
          created: 1,
          model: "demo",
          choices: [],
          usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 },
        }) +
        "data: [DONE]\n\n",
    );
  };
  const response = await admin.json(endpoint, "POST", {
    messages,
    systemPrompt: "Count",
    temperature: 0.3,
    maxTokens: 256,
    topP: 0.9,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const reader = new SseStreamReader(response.body!);
  try {
    expect(await reader.nextChunk()).toMatchObject({
      event: "reasoning",
      data: JSON.stringify({ type: "reasoning", delta: "thinking" }),
    });
    await delay(45);
  } finally {
    resume.resolve();
  }
  expect(await reader.nextChunk()).toMatchObject({
    event: "text",
    data: JSON.stringify({ type: "text", delta: "Three" }),
  });
  const done = JSON.parse((await reader.nextEvent("done")).data!);
  expect(done).toMatchObject({
    type: "done",
    usage: { inputTokens: 7, outputTokens: 5, totalTokens: 12 },
  });
  expect(done.ttftMs).toBeGreaterThanOrEqual(35);
  expect(done.elapsedMs - done.ttftMs).toBeGreaterThanOrEqual(40);
  expect(done.tokensPerSecond).toBeCloseTo(5000 / (done.elapsedMs - done.ttftMs), 1);
  expect(await sent.promise).toMatchObject({
    url: "/v1/chat/completions",
    auth: "Bearer debug-secret",
    body: {
      model: "demo",
      messages: [{ role: "system", content: "Count" }, ...messages],
      max_tokens: 256,
      temperature: 0.3,
      top_p: 0.9,
      stream: true,
      stream_options: { include_usage: true },
    },
  });
});

it("redacts split and repeated credentials and flushes partial matches at channel boundaries", async () => {
  gateway = (_, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      delta({ reasoning_content: "think deb" }) +
        delta({ reasoning_content: "ug-se" }) +
        delta({ reasoning_content: "cret de" }) +
        delta({ content: "answer debug-" }) +
        delta({ content: "secretdebug-secret deb" }) +
        delta({}, "stop") +
        "data: [DONE]\n\n",
    );
  };
  const response = await admin.json(endpoint, "POST", { messages });
  const reader = new SseStreamReader(response.body!);
  const output = { text: "", reasoning: "" };
  for (;;) {
    const chunk = await reader.nextChunk();
    if (chunk.event === "done") break;
    if (chunk.event !== "reasoning" && chunk.event !== "text")
      throw new Error("Unexpected debug event");
    output[chunk.event] += JSON.parse(chunk.data!).delta;
  }
  expect(output).toEqual({
    reasoning: "think [redacted] de",
    text: "answer [redacted][redacted] deb",
  });
});

// Redirect vendor sockets only at the DNS/TLS boundary so preset URL checks and credentials stay real.
vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof dns>()),
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("node:https", async (importOriginal) => {
  const { request } = await import("node:http");
  return {
    ...(await importOriginal<typeof https>()),
    request: (
      url: URL,
      options: Pick<RequestOptions, "method" | "signal"> & { headers: Record<string, string> },
      receive: (response: IncomingMessage) => void,
    ) =>
      request(
        "http://" + host + url.pathname + url.search,
        { ...options, headers: { ...options.headers, host: url.host } },
        receive,
      ),
  };
});
it.each([
  {
    provider: "anthropic",
    api: "anthropic",
    name: "claude-sonnet-4-6",
    baseUrl: "https://api.anthropic.com/v1",
    url: "/v1/messages?beta=true",
    header: "x-api-key",
    options: { max_tokens: 256, output_config: { effort: "high" } },
    events: [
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
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "idea" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "answer" } },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ],
  },
  {
    provider: "gemini",
    api: "gemini",
    name: "gemini-2.5-flash",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    url: "/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    header: "x-goog-api-key",
    options: {
      generationConfig: { maxOutputTokens: 256, thinkingConfig: { includeThoughts: true } },
    },
    events: [
      { candidates: [{ content: { role: "model", parts: [{ thought: true, text: "idea" }] } }] },
      {
        candidates: [
          { content: { role: "model", parts: [{ text: "answer" }] }, finishReason: "STOP" },
        ],
        usageMetadata: {
          promptTokenCount: 7,
          candidatesTokenCount: 4,
          thoughtsTokenCount: 1,
          totalTokenCount: 12,
        },
      },
    ],
  },
  {
    provider: "openai",
    api: "responses",
    name: "gpt-5",
    baseUrl: "https://api.openai.com/v1",
    url: "/v1/responses",
    header: "authorization",
    options: { max_output_tokens: 256, reasoning: { effort: "high" } },
    events: [
      { type: "response.created", response: { id: "resp_1", status: "in_progress", output: [] } },
      {
        type: "response.reasoning_summary_text.delta",
        delta: "idea",
        item_id: "rs_1",
        output_index: 0,
        summary_index: 0,
      },
      {
        type: "response.output_text.delta",
        delta: "answer",
        item_id: "msg_1",
        output_index: 1,
        content_index: 0,
      },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          status: "completed",
          output: [],
          usage: { input_tokens: 7, output_tokens: 5, total_tokens: 12 },
        },
      },
    ],
  },
])(
  "uses the managed $api transport and normalizes reasoning and usage",
  async ({ provider, api, name, baseUrl, url, header, options, events }) => {
    const target = await register(name, provider, baseUrl);
    const sent = Promise.withResolvers<unknown>();
    gateway = async (req, res) => {
      sent.resolve({ url: req.url, key: req.headers[header], body: await json(req) });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(
        events
          .map((event) => ("type" in event ? "event: " + event.type + "\n" : "") + frame(event))
          .join(""),
      );
    };
    const response = await admin.json(target, "POST", {
      messages,
      api,
      reasoningEffort: "high",
      maxTokens: 256,
    });
    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(await sent.promise).toMatchObject({
      url,
      key: provider === "openai" ? "Bearer debug-secret" : "debug-secret",
      body: options,
    });
    expect(stream).toContain('"delta":"idea"');
    expect(stream).toContain('"delta":"answer"');
    expect(stream).toContain('"usage":{"inputTokens":7,"outputTokens":5,"totalTokens":12}');
    expect(stream).not.toContain("debug-secret");
  },
);

it("rejects non-language models, invalid protocols, unsupported efforts and excessive history before sending", async () => {
  const sent = vi.fn();
  gateway = (_, res) => {
    sent();
    res.end();
  };
  const embedding = await register("vectors", "custom", "http://" + host + "/v1", "embedding");
  expect((await admin.json(embedding, "POST", { messages })).status).toBe(400);
  for (const body of [
    { messages, api: "anthropic" },
    { messages, api: "invalid" },
    { messages, reasoningEffort: "high" },
    { messages, temperature: 2.1 },
    { messages, maxTokens: 8193 },
    { messages: [] },
    { messages: [{ role: "system", content: "hello" }] },
    { messages: [{ role: "user", content: "x".repeat(16001) }] },
    { messages: Array(65).fill(messages[0]) },
    { messages: Array(10).fill({ role: "user", content: "你".repeat(12000) }) },
  ])
    expect((await admin.json(endpoint, "POST", body)).status).toBe(400);
  expect(sent).not.toHaveBeenCalled();
});
it.each([401, 200])("never forwards upstream HTTP or SSE errors (%i)", async (status) => {
  gateway = (_, res) => {
    res.writeHead(status, {
      "content-type": status === 200 ? "text/event-stream" : "application/json",
    });
    const error = { error: { message: "debug-secret at 127.0.0.1" } };
    res.end(status === 200 ? frame(error) : JSON.stringify(error));
  };
  const response = await admin.json(endpoint, "POST", { messages });
  expect(await response.text()).toBe('event: error\ndata: {"type":"error"}\n\n');
});
it("cancels the live upstream socket as soon as the reader disconnects", async () => {
  const closed = Promise.withResolvers<void>();
  gateway = (_, res) => {
    res.once("close", () => closed.resolve());
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(delta({ content: "partial" }));
  };
  const response = await admin.json(endpoint, "POST", { messages });
  const reader = new SseStreamReader(response.body!);
  expect((await reader.nextChunk()).event).toBe("text");
  await reader.cancel();
  await closed.promise;
}, 5000);

it("uses the OpenAI completion limit and leaves unreported usage and speed unknown", async () => {
  const target = await register("gpt-5-mini", "openai", "https://api.openai.com/v1");
  const sent = Promise.withResolvers<unknown>();
  gateway = async (req, res) => {
    sent.resolve(await json(req));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(delta({ content: "answer" }, "stop") + "data: [DONE]\n\n");
  };
  const response = await admin.json(target, "POST", {
    messages,
    maxTokens: 350,
    reasoningEffort: "high",
  });
  const reader = new SseStreamReader(response.body!);
  const done = JSON.parse((await reader.nextEvent("done")).data!);
  expect(done).toMatchObject({
    tokensPerSecond: null,
    usage: { inputTokens: null, outputTokens: null, totalTokens: null },
  });
  expect(await sent.promise).toMatchObject({
    max_completion_tokens: 350,
    reasoning_effort: "high",
  });
});

it("aborts the upstream request even before it sends headers", async () => {
  const received = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  gateway = (_, res) => {
    res.once("close", () => closed.resolve());
    received.resolve();
  };
  const controller = new AbortController();
  const response = await admin.request(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages }),
    signal: controller.signal,
  });
  await received.promise;
  controller.abort();
  await closed.promise;
  expect(await response.text()).toBe("");
}, 5000);

it("preserves a partial reply but never exposes the gateway error or reports successful completion", async () => {
  gateway = (_, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      delta({ content: "partial" }) +
        frame({ error: { message: "debug-secret from http://internal" } }),
    );
  };
  const response = await admin.json(endpoint, "POST", { messages });
  const stream = await response.text();
  expect(stream).toContain('"delta":"partial"');
  expect(stream).toContain("event: error");
  expect(stream).not.toMatch(/debug-secret|internal|event: done/);
});
