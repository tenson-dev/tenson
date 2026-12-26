import type * as dns from "node:dns/promises";
import { createServer, type IncomingMessage, type RequestOptions } from "node:http";
import type * as https from "node:https";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";

import { chat } from "@tenson/agent/testing";
import { parseBody } from "hono/utils/body";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { assertModelConnection } from "../../../src/modules/agent/models/connection";
import { debugModel } from "../../../src/modules/agent/models/debug/service";
import {
  isModelTypeSupported,
  providers,
} from "../../../src/modules/agent/models/providers/catalog";
import { probeModel } from "../../../src/modules/agent/models/providers/probe";
import { agentAdapter, clientOptions } from "../../../src/modules/agent/models/runtime";

describe("model provider catalog", () => {
  it("offers only probeable model types and prevents unsupported pairings", () => {
    expect(providers.map(({ id }) => id).sort()).toEqual([
      "anthropic",
      "ark",
      "bailian",
      "cloudflare",
      "custom",
      "deepseek",
      "gemini",
      "llmgateway",
      "lovable",
      "moonshot",
      "neon",
      "ollama",
      "openai",
      "openrouter",
      "siliconflow",
      "vercel",
      "zhipu",
    ]);
    expect(isModelTypeSupported("openai", "asr")).toBe(true);
    expect(isModelTypeSupported("anthropic", "embedding")).toBe(false);
    expect(isModelTypeSupported("custom", "rerank")).toBe(true);
    expect(isModelTypeSupported("unknown", "llm")).toBe(false);
  });
});

const connection = {
  provider: "custom",
  baseUrl: "http://127.0.0.1:11434/v1",
  accountId: "",
  gatewayId: "",
};
const allowedHosts = ["127.0.0.1:11434"];

describe("model connection addresses", () => {
  it("only permits private gateways explicitly approved by the deployment", async () => {
    await expect(assertModelConnection(connection, [])).rejects.toThrow();
    await expect(assertModelConnection(connection, ["127.0.0.1:1234"])).rejects.toThrow();
    await expect(assertModelConnection(connection, allowedHosts)).resolves.toBeUndefined();
  });
});

const llm = { ...connection, name: "text-test", type: "llm", apiKey: "model-probe-key" };
const completion = { choices: [{ message: { role: "assistant", content: "OK" } }] };

async function gateway(reply: unknown, status = 200, location?: string) {
  const requests: Request[] = [];
  const server = createServer((req, res) => {
    void buffer(req).then(
      (body) => {
        requests.push(
          new Request(`http://${req.headers.host}${req.url}`, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body,
          }),
        );
        if (location) res.setHeader("location", location);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(reply));
      },
      () => res.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.close();
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { requests, host, baseUrl: `http://${host}/api/v1` };
}

describe("model probes", () => {
  it("tests the chosen language model on an approved gateway using its exact base path and key", async () => {
    const { requests, host, baseUrl } = await gateway(completion);
    await probeModel({ ...llm, baseUrl }, [host]);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request!.url).toBe(`${baseUrl}/chat/completions`);
    expect(request!.method).toBe("POST");
    expect(request!.headers.get("authorization")).toBe("Bearer model-probe-key");
    expect(await request!.json()).toMatchObject({
      model: "text-test",
      messages: [{ role: "user", content: expect.any(String) }],
    });
  });
});

it("never sends a preset key to an allowlisted replacement host", async () => {
  const { requests, host, baseUrl } = await gateway(completion);
  const input = { ...llm, provider: "openai", baseUrl };
  await expect(probeModel(input, [host])).rejects.toThrow();
  expect(requests).toHaveLength(0);
  await expect(assertModelConnection(input, [host])).rejects.toThrow();
});

it.each([
  { provider: "custom", baseUrl: "http://127.0.0.1:11434/v1?api_key=secret" },
  { provider: "custom", baseUrl: "http://127.0.0.1:11434/v1#secret" },
  { provider: "ollama", baseUrl: "http://user:pass@127.0.0.1:11434/v1" },
  { provider: "custom", gatewayId: "out-of-place" },
  { provider: "custom", accountId: "out-of-place" },
  { provider: "neon", baseUrl: "http://127.0.0.1:11434" },
])("rejects credentials in URLs and invalid gateway fields ($provider)", async (fields) => {
  await expect(assertModelConnection({ ...connection, ...fields }, allowedHosts)).rejects.toThrow();
});

it.each([
  { status: 401, reply: completion },
  { status: 200, reply: { error: { message: "model-probe-key" } } },
  { status: 200, reply: { choices: [{ message: { content: "  " } }] } },
  { status: 200, reply: { choices: [] } },
  { status: 200, reply: { choices: [{ message: { role: "user", content: "OK" } }] } },
])(
  "rejects unsuccessful or invalid chat responses without echoing upstream data",
  async ({ reply, status }) => {
    const { host, baseUrl } = await gateway(reply, status);
    await expect(probeModel({ ...llm, baseUrl }, [host])).rejects.toThrow(/^Model probe failed$/);
  },
);

it("validates the embedding vector for the selected model", async () => {
  const valid = await gateway({ data: [{ index: 0, embedding: [0.25, -0.1] }] });
  await probeModel({ ...llm, baseUrl: valid.baseUrl, type: "embedding" }, [valid.host]);
  expect(valid.requests[0]!.url).toBe(`${valid.baseUrl}/embeddings`);
  expect(await valid.requests[0]!.json()).toMatchObject({
    model: "text-test",
    input: expect.any(String),
  });
  const invalid = await gateway({ data: [{ embedding: ["not a number"] }] });
  await expect(
    probeModel({ ...llm, baseUrl: invalid.baseUrl, type: "embedding" }, [invalid.host]),
  ).rejects.toThrow();
});

it("reranks documents with the Cohere protocol offered by Vercel and OpenRouter", async () => {
  const { host, baseUrl, requests } = await gateway({
    results: [{ index: 0, relevance_score: 0.94 }],
  });
  await probeModel({ ...llm, baseUrl, type: "rerank", name: "cohere/rerank-v3.5" }, [host]);
  expect(requests[0]!.url).toBe(`${baseUrl}/rerank`);
  expect(await requests[0]!.json()).toMatchObject({
    model: "cohere/rerank-v3.5",
    query: expect.any(String),
    documents: [expect.any(String), expect.any(String)],
    top_n: 1,
  });
  expect(isModelTypeSupported("vercel", "rerank")).toBe(true);
  expect(isModelTypeSupported("openrouter", "rerank")).toBe(true);
  const invalid = await gateway({ results: [{ index: 5, relevance_score: 0.9 }] });
  await expect(
    probeModel({ ...llm, baseUrl: invalid.baseUrl, type: "rerank" }, [invalid.host]),
  ).rejects.toThrow();
});

it("includes a self-contained image for a vision-enabled language model probe", async () => {
  const { host, baseUrl, requests } = await gateway(completion);
  await probeModel({ ...llm, baseUrl, supportsVision: true }, [host]);
  expect(await requests[0]!.json()).toMatchObject({
    messages: [
      {
        role: "user",
        content: expect.arrayContaining([
          {
            type: "image_url",
            image_url: { url: expect.stringMatching(/^data:image\/png;base64,iVBORw0KGgo/) },
          },
        ]),
      },
    ],
  });
});

it("uploads a real WAV file and accepts a silent transcription only when text is present", async () => {
  const { host, baseUrl, requests } = await gateway({ text: "" });
  await probeModel({ ...llm, baseUrl, type: "asr", name: "whisper-1" }, [host]);
  expect(requests[0]!.url).toBe(`${baseUrl}/audio/transcriptions`);
  const form = await parseBody(requests[0]!);
  expect(form.model).toBe("whisper-1");
  const audio = form.file as File;
  expect(audio.type).toBe("audio/wav");
  const wav = Buffer.from(await audio.arrayBuffer());
  expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
  expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
  expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
  const missing = await gateway({ response: "OK" });
  await expect(
    probeModel({ ...llm, baseUrl: missing.baseUrl, type: "asr" }, [missing.host]),
  ).rejects.toThrow();
});

it("distinguishes type-specific suggestions from free-form model names", () => {
  const openai = providers.find(({ id }) => id === "openai")!;
  expect(openai.models.filter(({ type }) => type === "asr").map(({ name }) => name)).toEqual([
    "gpt-transcribe",
  ]);
  expect(openai.models.filter(({ type }) => type === "llm").map(({ name }) => name)).toEqual([
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ]);
  expect(isModelTypeSupported("openai", "llm", "gpt-transcribe")).toBe(false);
  expect(isModelTypeSupported("openai", "llm", "gpt-6.3-astra")).toBe(true);
  expect(isModelTypeSupported("openai", "llm", "my-new-model")).toBe(true);
});

it("does not turn an unsupported model type into a language request", async () => {
  const { host, baseUrl, requests } = await gateway(completion);
  await expect(
    probeModel({ ...llm, provider: "ollama", baseUrl, type: "rerank" }, [host]),
  ).rejects.toThrow();
  await expect(
    probeModel({ ...llm, baseUrl, type: "embedding", supportsVision: true }, [host]),
  ).rejects.toThrow();
  await expect(probeModel({ ...llm, baseUrl, type: "unknown" }, [host])).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

// Route only the external DNS and HTTPS boundaries to a local server. The production request
// builder and the SSRF checks still decide what host, path, headers, and body would be sent.
let tlsHost: string;
let dnsAddress: string | Promise<string> = "93.184.216.34";
vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof dns>()),
  lookup: async () => [{ address: await dnsAddress, family: 4 }],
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
        `http://${tlsHost}${url.pathname}`,
        { ...options, headers: { ...options.headers, host: url.host } },
        receive,
      ),
  };
});

it("probes Ark's multimodal embedding endpoint with a text item and validates its single vector", async () => {
  const input = {
    ...llm,
    provider: "ark",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    type: "embedding",
    name: "doubao-embedding-vision-251215",
  };
  const { host, requests } = await gateway({ data: { embedding: [0.7, -0.1] } });
  tlsHost = host;
  await probeModel(input, []);
  expect(new URL(requests[0]!.url).pathname).toBe("/api/v3/embeddings/multimodal");
  expect(await requests[0]!.json()).toEqual({
    model: input.name,
    input: [{ type: "text", text: expect.any(String) }],
  });
  tlsHost = (await gateway({ data: { embedding: [] } })).host;
  await expect(probeModel(input, [])).rejects.toThrow();
});

it("uses the Neon branch gateway and restricts it to the documented HTTPS host pattern", async () => {
  const { host, requests } = await gateway(completion);
  tlsHost = host;
  const branch = "br-winter-pond-aptw82ef-api.ai.c-2.us-east-2.aws.neon.tech";
  const input = { ...llm, provider: "neon", baseUrl: `https://${branch}` };
  await assertModelConnection(input, []);
  await probeModel(input, []);
  expect(requests[0]!.headers.get("host")).toBe(branch);
  expect(new URL(requests[0]!.url).pathname).toBe("/v1/chat/completions");
  for (const url of [
    `https://${branch}.example.com`,
    `http://${branch}`,
    `https://${branch}/other`,
    `https://${branch}:3000`,
    "https://console.neon.tech",
  ]) {
    await expect(assertModelConnection({ ...input, baseUrl: url }, [])).rejects.toThrow();
  }
});

it("uses the selected Cloudflare account and AI Gateway with the account-scoped REST endpoint", async () => {
  const { host, requests } = await gateway(completion);
  tlsHost = host;
  const input = {
    ...llm,
    provider: "cloudflare",
    name: "openai/gpt-6.3-astra",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts",
    accountId: "0123456789abcdef0123456789abcdef",
    gatewayId: "team-one",
  };
  await probeModel(input, []);
  expect(requests[0]!.headers.get("host")).toBe("api.cloudflare.com");
  expect(new URL(requests[0]!.url).pathname).toBe(
    "/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/chat/completions",
  );
  expect(requests[0]!.headers.get("cf-aig-gateway-id")).toBe("team-one");
  expect(requests[0]!.headers.get("authorization")).toBe("Bearer model-probe-key");
  for (const fields of [
    { accountId: "" },
    { accountId: "../test" },
    { gatewayId: "" },
    { gatewayId: "line\nbreak" },
  ]) {
    await expect(assertModelConnection({ ...input, ...fields }, [])).rejects.toThrow();
  }
});

it("uses Anthropic Messages authentication, image blocks and text results", async () => {
  const { host, requests } = await gateway({
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "red" }],
  });
  tlsHost = host;
  const input = {
    ...llm,
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    name: "claude-sonnet-5-5",
    supportsVision: true,
  };
  await probeModel(input, []);
  const request = requests[0]!;
  expect(new URL(request.url).pathname).toBe("/v1/messages");
  expect(request.headers.get("x-api-key")).toBe("model-probe-key");
  expect(request.headers.get("authorization")).toBeNull();
  expect(request.headers.get("anthropic-version")).toBe("2026-10-21");
  expect(await request.json()).toMatchObject({
    model: "claude-sonnet-5-5",
    max_tokens: expect.any(Number),
    messages: [
      {
        role: "user",
        content: expect.arrayContaining([
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: expect.stringMatching(/^iVBORw0KGgo/),
            },
          },
        ]),
      },
    ],
  });
  const invalid = await gateway(completion);
  tlsHost = invalid.host;
  await expect(probeModel(input, [])).rejects.toThrow();
});

it("saves a fixed vendor endpoint offline but checks its resolved address before sending credentials", async () => {
  const { host, requests } = await gateway(completion);
  tlsHost = host;
  dnsAddress = "198.18.0.1";
  onTestFinished(() => {
    dnsAddress = "93.184.216.34";
  });
  const input = { ...llm, provider: "openai", baseUrl: "https://api.openai.com/v1" };
  await expect(assertModelConnection(input, [])).resolves.toBeUndefined();
  await expect(probeModel(input, [])).rejects.toThrow();
  expect(requests).toHaveLength(0);
  await expect(assertModelConnection({ ...input, provider: "custom" }, [])).rejects.toThrow();
});

it("bounds response bytes even when a server sends successful JSON with no declared length", async () => {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.write(" ".repeat(1024 * 1024));
    res.end(JSON.stringify(completion));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.close();
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  await expect(probeModel({ ...llm, baseUrl: `http://${host}/v1` }, [host])).rejects.toThrow();
});

it("does not send credentials when the server deadline expires, even if the caller is still connected", async () => {
  const { host, baseUrl, requests } = await gateway(completion);
  const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
  onTestFinished(() => {
    deadline.mockRestore();
  });
  await expect(
    probeModel({ ...llm, baseUrl }, [host], new AbortController().signal),
  ).rejects.toThrow();
  expect(requests).toHaveLength(0);
});

it("sends OpenRouter transcription as base64 input_audio to the dedicated speech endpoint", async () => {
  const { host, requests } = await gateway({ text: "", usage: { seconds: 1 } });
  tlsHost = host;
  await probeModel(
    {
      ...llm,
      provider: "openrouter",
      baseUrl: "https://openrouter.ai/api/v1",
      type: "asr",
      name: "openai/gpt-transcribe",
    },
    [],
  );
  const request = requests[0]!;
  expect(new URL(request.url).pathname).toBe("/api/v1/audio/transcriptions");
  expect(request.headers.get("content-type")).toBe("application/json");
  expect(await request.json()).toMatchObject({
    model: "openai/gpt-transcribe",
    input_audio: { format: "wav", data: expect.stringMatching(/^UklGR/) },
  });
});

it("sends Lovable gateway headers only to the official Lovable endpoint", async () => {
  const { host, requests, baseUrl } = await gateway(completion);
  tlsHost = host;
  await probeModel(
    {
      ...llm,
      provider: "lovable",
      baseUrl: "https://ai.gateway.lovable.dev/v1",
      name: "google/gemini-4-carbon",
    },
    [],
  );
  expect(requests[0]!.headers.get("authorization")).toBe("Bearer model-probe-key");
  expect(requests[0]!.headers.get("lovable-api-key")).toBe("model-probe-key");
  expect(requests[0]!.headers.get("x-lovable-aig-sdk")).toBe("tanstack-ai");
  await probeModel({ ...llm, baseUrl }, [host]);
  expect(requests[1]!.headers.has("lovable-api-key")).toBe(false);
});

it("requires an explicit deployment allowance for credentials over HTTP", async () => {
  const input = { ...llm, baseUrl: "http://public.example.test/v1" };
  await expect(assertModelConnection(input, [])).rejects.toThrow();
  await expect(assertModelConnection({ ...input, apiKey: undefined }, [])).resolves.toBeUndefined();
  await expect(assertModelConnection(input, ["public.example.test:80"])).resolves.toBeUndefined();
  await expect(
    assertModelConnection({ ...input, baseUrl: "https://public.example.test/v1" }, []),
  ).resolves.toBeUndefined();
});

it("cancels a probe while the external DNS lookup is pending", async () => {
  const { host, requests } = await gateway(completion);
  tlsHost = host;
  const lookup = Promise.withResolvers<string>();
  dnsAddress = lookup.promise;
  onTestFinished(() => {
    dnsAddress = "93.184.216.34";
    lookup.resolve(dnsAddress);
  });
  const caller = new AbortController();
  const input = { ...llm, provider: "openai", baseUrl: "https://api.openai.com/v1" };
  const probe = probeModel(input, [], caller.signal).then(
    () => "succeeded",
    () => "cancelled",
  );
  await setImmediate();
  caller.abort();
  expect(await Promise.race([probe, setImmediate("waiting")])).toBe("cancelled");
  expect(requests).toHaveLength(0);
});

it("rejects redirects without forwarding the probe key even to another trusted gateway", async () => {
  const target = await gateway(completion);
  const source = await gateway(completion, 307, target.baseUrl);
  await expect(
    probeModel({ ...llm, baseUrl: source.baseUrl }, [source.host, target.host]),
  ).rejects.toThrow();
  expect(source.requests).toHaveLength(1);
  expect(target.requests).toHaveLength(0);
});

it("compares query and candidate vectors by index and reports cosine scores in rank order", async () => {
  const { host, baseUrl, requests } = await gateway({
    data: [
      { index: 2, embedding: [1, 0] },
      { index: 0, embedding: [2, 0] },
      { index: 1, embedding: [0, 1] },
    ],
  });
  const result = await debugModel(
    { ...llm, baseUrl },
    { type: "embedding", input: "fruit", documents: ["chair", "apple"] },
    [host],
  );
  expect(await requests[0]!.json()).toEqual({
    model: llm.name,
    input: ["fruit", "chair", "apple"],
  });
  expect(result).toMatchObject({
    ok: true,
    response: {
      type: "similarity",
      dimension: 2,
      results: [
        { index: 1, score: 1 },
        { index: 0, score: 0 },
      ],
    },
  });
});

it("reranks all user documents and rejects indices outside the actual input", async () => {
  const body = { type: "rerank", input: "news", documents: ["sport", "local", "tech"] } as const;
  const run = async (index: number) => {
    const server = await gateway({
      results: [
        { index, relevance_score: 0.95 },
        { index: 0, relevance_score: 0.5 },
        { index: 1, relevance_score: 0.2 },
      ],
    });
    const result = await debugModel(
      { ...llm, baseUrl: server.baseUrl },
      { ...body, documents: [...body.documents] },
      [server.host],
    );
    expect(await server.requests[0]!.json()).toEqual({
      model: llm.name,
      query: "news",
      documents: body.documents,
      top_n: 3,
    });
    return result;
  };
  expect(await run(2)).toMatchObject({
    ok: true,
    response: {
      type: "rerank",
      results: [
        { index: 2, score: 0.95 },
        { index: 0, score: 0.5 },
        { index: 1, score: 0.2 },
      ],
    },
  });
  expect(await run(3)).toMatchObject({ ok: false, error: "invalidResponse" });
});

it("forwards uploaded image bytes and the user's vision question", async () => {
  const server = await gateway(completion);
  const image = { mime: "image/jpeg", data: "/9j/2Q==" } as const;
  const result = await debugModel(
    { ...llm, baseUrl: server.baseUrl },
    { type: "llm", input: "What?", image, maxTokens: 1024 },
    [server.host],
  );
  expect(await server.requests[0]!.json()).toMatchObject({
    messages: [
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/2Q==" } },
          { type: "text", text: "What?" },
        ],
      },
    ],
  });
  expect(result).toMatchObject({ ok: true, response: { type: "llm", text: "OK" } });
});

it("transcribes the uploaded audio and hides reflected credentials", async () => {
  const server = await gateway({
    text: "hello " + llm.apiKey,
    headers: { authorization: llm.apiKey },
  });
  const audio = { mime: "audio/mpeg", data: "SUQzBA==" } as const;
  const result = await debugModel({ ...llm, baseUrl: server.baseUrl }, { type: "asr", audio }, [
    server.host,
  ]);
  expect(result).toMatchObject({ ok: true, response: { type: "asr", text: "hello [redacted]" } });
  expect(JSON.stringify(result)).not.toContain(llm.apiKey);
  const file = (await parseBody(server.requests[0]!)).file as File;
  expect(file.type).toBe(audio.mime);
  expect(Buffer.from(await file.arrayBuffer()).toString("base64")).toBe(audio.data);
});

it("compares a query with an image candidate using separate Ark embeddings", async () => {
  const server = await gateway({ data: { embedding: [1, 0] } });
  tlsHost = server.host;
  const result = await debugModel(
    { ...llm, provider: "ark", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" },
    { type: "embedding", input: "a cat", image: { mime: "image/png", data: "iVBORw==" } },
    [],
  );
  expect(result).toMatchObject({
    ok: true,
    response: { type: "similarity", results: [{ index: 0, score: 1 }] },
  });
  expect(await server.requests[1]!.json()).toMatchObject({
    input: [{ type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } }],
  });
});

it("sends language parameters and the token budget using the OpenAI completion contract", async () => {
  const server = await gateway({
    ...completion,
    usage: { prompt_tokens: 5, completion_tokens: 2 },
  });
  tlsHost = server.host;
  const result = await debugModel(
    { ...llm, name: "gpt-6-luna", provider: "openai", baseUrl: "https://api.openai.com/v1" },
    {
      type: "llm",
      input: "ping",
      systemPrompt: "answer briefly",
      maxTokens: 256,
      reasoningEffort: "max",
    },
    [],
  );
  expect(await server.requests[0]!.json()).toEqual({
    model: "gpt-6-luna",
    messages: [
      { role: "system", content: "answer briefly" },
      { role: "user", content: "ping" },
    ],
    max_completion_tokens: 256,
    reasoning_effort: "max",
  });
  expect(result).toMatchObject({
    ok: true,
    response: { text: "OK", inputTokens: 5, outputTokens: 2 },
  });
});

it("distinguishes invalid successful replies from HTTP errors without exposing gateway text", async () => {
  const body = { type: "llm", input: "ping", maxTokens: 64 } as const;
  for (const status of [204, 401, 429]) {
    const server = await gateway({ error: { message: llm.apiKey } }, status);
    const result = await debugModel({ ...llm, baseUrl: server.baseUrl }, body, [server.host]);
    expect(result).toMatchObject(
      status === 204
        ? { ok: false, error: "invalidResponse" }
        : { ok: false, error: "upstream", status },
    );
    expect(JSON.stringify(result)).not.toContain(llm.apiKey);
  }
});

it.each([
  ["anthropic", "https://api.anthropic.com/v1", "claude-sonnet-4-6", "/v1/messages", "x-api-key"],
  [
    "gemini",
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "gemini-2.5-flash",
    "/v1beta/models/gemini-2.5-flash:streamGenerateContent",
    "x-goog-api-key",
  ],
] as const)(
  "injects only the managed credential on the validated %s runtime endpoint",
  async (provider, baseUrl, model, path, key) => {
    const { host, requests } = await gateway({}, 401);
    tlsHost = host;
    const target = { ...llm, provider, baseUrl };
    const options = clientOptions(target, [], async () => {}, provider);
    const adapter = agentAdapter({ ...options, model, api: provider, reasoningEffort: null });
    const events = [];
    for await (const chunk of chat({
      adapter,
      messages: [{ role: "user", content: "Hello" }],
      threadId: "native",
      debug: false,
      stream: true,
    }))
      events.push(chunk.type);
    expect(events).toContain("RUN_ERROR");
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.headers.get("host")).toBe(new URL(baseUrl).host);
    expect(new URL(request.url).pathname).toBe(path);
    expect(request.headers.get(key)).toBe("model-probe-key");
    expect(request.headers.get("authorization")).toBeNull();
    expect(
      request.headers.get(provider === "anthropic" ? "x-goog-api-key" : "x-api-key"),
    ).toBeNull();
    expect(request.url).not.toContain("model-probe-key");
  },
);
