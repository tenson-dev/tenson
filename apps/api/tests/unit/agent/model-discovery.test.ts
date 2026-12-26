import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import * as network from "../../../src/lib/infra/ssrf";
import { providers } from "../../../src/modules/agent/models/providers/catalog";
import { discoverModels } from "../../../src/modules/agent/models/providers/discovery";

const draft = { provider: "custom", accountId: "", gatewayId: "", apiKey: "only-for-tests" };

describe("model discovery", () => {
  it("reads only IDs and display names from an approved endpoint and keeps a single entry per ID", async () => {
    const calls: unknown[] = [];
    const server = createServer((req, res) => {
      calls.push([req.method, req.url, req.headers.authorization]);
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: [
            { id: "new-model", name: "New model", internal: req.headers.authorization },
            { id: "new-model" },
            { id: "another" },
          ],
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => {
      server.close();
    });
    const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
    const connection = { ...draft, baseUrl: "http://" + host + "/team/v1" };
    await expect(discoverModels(connection, "llm", [])).rejects.toThrow();
    const result = await discoverModels(connection, "llm", [host]);
    expect(result).toEqual({
      source: "server",
      items: [
        { name: "new-model", displayName: "New model", supportsVision: false },
        { name: "another", displayName: "", supportsVision: false },
      ],
    });
    expect(calls).toEqual([["GET", "/team/v1/models", "Bearer only-for-tests"]]);
  });
});

function directory(...pages: unknown[]) {
  const requests: Request[] = [];
  const mock = vi.spyOn(network, "createSafeNetworkFetch").mockReturnValue(async (input) => {
    const req = new Request(input);
    requests.push(req);
    const page = pages.shift();
    if (page === undefined) throw new Error("Unexpected directory request");
    return page instanceof Response ? page : Response.json(page);
  });
  onTestFinished(() => {
    mock.mockRestore();
  });
  return requests;
}
function vendor(id: string) {
  const baseUrl = providers.find((p) => p.id === id)!.baseUrl;
  return { ...draft, provider: id, baseUrl };
}

it.each([
  ["openai", "llm", "https://api.openai.com/v1/models"],
  ["deepseek", "llm", "https://api.deepseek.com/models"],
  ["ark", "llm", "https://ark.cn-beijing.volces.com/api/v3/models"],
  ["zhipu", "llm", "https://open.bigmodel.cn/api/paas/v4/models"],
  ["moonshot", "llm", "https://api.moonshot.cn/v1/models"],
  ["ollama", "embedding", "http://127.0.0.1:11434/v1/models"],
  ["llmgateway", "llm", "https://api.llmgateway.io/v1/models"],
  ["neon", "embedding", "https://br-snow-api.ai.c-2.us-east-2.aws.neon.tech/v1/models"],
] as const)(
  "uses the selected %s connection for its model directory",
  async (provider, type, url) => {
    const calls = directory({ data: [{ id: "some-new-model" }] });
    const connection = vendor(provider);
    if (provider === "neon")
      connection.baseUrl = "https://br-snow-api.ai.c-2.us-east-2.aws.neon.tech";
    const result = await discoverModels(connection, type, ["127.0.0.1:11434"]);
    expect(result.source).toBe(provider === "ollama" ? "server" : "account");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(url);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer only-for-tests");
  },
);

it.each([
  ["llm", "text"],
  ["embedding", "embeddings"],
  ["rerank", "rerank"],
  ["asr", "transcription"],
] as const)("uses the account-filtered OpenRouter catalog for %s", async (type, modality) => {
  const calls = directory({
    data: [
      { id: "one", architecture: { input_modalities: ["text", "image"] } },
      { id: "two", architecture: { input_modalities: ["text"] } },
    ],
  });
  const result = await discoverModels(vendor("openrouter"), type, []);
  expect(result.source).toBe("account");
  expect(calls[0]!.url).toBe(
    "https://openrouter.ai/api/v1/models/user?output_modalities=" + modality,
  );
  expect(calls[0]!.headers.get("authorization")).toBe("Bearer only-for-tests");
  expect(result.items).toEqual([
    { name: "one", displayName: "", supportsVision: type === "llm" },
    { name: "two", displayName: "", supportsVision: false },
  ]);
});

it.each([
  ["llm", "TG"],
  ["embedding", "TR"],
] as const)(
  "reads every page of the Bailian %s directory from the DashScope API",
  async (type, capability) => {
    const calls = directory(
      ...["a", "b"].map((model, index) => ({
        success: true,
        output: {
          page_no: index + 1,
          page_size: 1,
          total: 2,
          models: [
            {
              model,
              name: model.toUpperCase(),
              capabilities: index === 0 ? [capability, "VU"] : [capability],
            },
          ],
        },
      })),
    );
    const result = await discoverModels(vendor("bailian"), type, []);
    expect(result).toEqual({
      source: "account",
      items: [
        { name: "a", displayName: "A", supportsVision: type === "llm" },
        { name: "b", displayName: "B", supportsVision: false },
      ],
    });
    expect(calls.map((req) => new URL(req.url).searchParams.get("page_no"))).toEqual(["1", "2"]);
    for (const request of calls) {
      const url = new URL(request.url);
      expect(url.origin + url.pathname).toBe("https://dashscope.aliyuncs.com/api/v1/models");
      expect(url.searchParams.get("capabilities")).toBe(capability);
      expect(request.headers.get("authorization")).toBe("Bearer only-for-tests");
    }
  },
);

it.each([
  [
    "llm",
    [
      { name: "text", displayName: "", supportsVision: false },
      { name: "vision", displayName: "", supportsVision: true },
    ],
  ],
  ["embedding", [{ name: "vector", displayName: "", supportsVision: false }]],
] as const)(
  "filters the Ark directory by output modality and detects vision for %s",
  async (type, expected) => {
    directory({
      data: [
        { id: "text", modalities: { input_modalities: ["text"], output_modalities: ["text"] } },
        {
          id: "vision",
          modalities: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        },
        {
          id: "image",
          modalities: { input_modalities: ["text", "image"], output_modalities: ["image"] },
        },
        {
          id: "vector",
          modalities: { input_modalities: ["text", "image"], output_modalities: ["embedding"] },
        },
      ],
    });
    const result = await discoverModels(vendor("ark"), type, []);
    expect(result.items).toEqual(expected);
  },
);

it("records vision capability from Kimi model metadata during language discovery", async () => {
  directory({
    data: [
      { id: "kimi-k3.1-pro", supports_image_in: true },
      { id: "code", supports_image_in: false, supports_video_in: true },
    ],
  });
  const llm = await discoverModels(vendor("moonshot"), "llm", []);
  expect(llm.items).toEqual([
    { name: "kimi-k3.1-pro", displayName: "", supportsVision: true },
    { name: "code", displayName: "", supportsVision: false },
  ]);
});

it.each([
  ["llm", "chat"],
  ["embedding", "embedding"],
  ["rerank", "reranker"],
  ["asr", "speech-to-text"],
] as const)(
  "requests SiliconFlow's %s subdirectory using the account key",
  async (type, subType) => {
    const calls = directory({ data: [{ id: "studio/new-model" }] });
    const result = await discoverModels(vendor("siliconflow"), type, []);
    expect(calls[0]!.url).toBe("https://api.siliconflow.cn/v1/models?sub_type=" + subType);
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer only-for-tests");
    expect(result).toEqual({
      source: "account",
      items: [{ name: "studio/new-model", displayName: "", supportsVision: false }],
    });
  },
);

it("reads paginated Gemini generation methods with a header credential and removes the resource prefix", async () => {
  const calls = directory(
    {
      models: [
        { name: "models/x", displayName: "X", supportedGenerationMethods: ["generateContent"] },
      ],
      nextPageToken: "more/a",
    },
    {
      models: [
        { name: "models/vector", supportedGenerationMethods: ["embedContent"] },
        { name: "models/y", supportedGenerationMethods: ["generateContent"] },
      ],
    },
  );
  const result = await discoverModels(vendor("gemini"), "llm", []);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.url).toBe(
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
  );
  expect(calls[0]!.headers.get("x-goog-api-key")).toBe(draft.apiKey);
  expect(new URL(calls[1]!.url).searchParams.get("pageToken")).toBe("more/a");
  expect(result.items).toEqual([
    { name: "x", displayName: "X", supportsVision: false },
    { name: "y", displayName: "", supportsVision: false },
  ]);
});

it("uses the Anthropic cursor and version without mixing provider credentials", async () => {
  const calls = directory(
    { data: [{ id: "alpha", display_name: "Alpha" }], has_more: true, last_id: "alpha" },
    { data: [{ id: "beta" }], has_more: false, last_id: "beta" },
  );
  const result = await discoverModels(vendor("anthropic"), "llm", []);
  expect(calls).toHaveLength(2);
  expect(calls[0]!.headers.get("x-api-key")).toBe(draft.apiKey);
  expect(calls[0]!.headers.has("anthropic-version")).toBe(true);
  expect(new URL(calls[1]!.url).searchParams.get("after_id")).toBe("alpha");
  expect(result.items).toEqual([
    { name: "alpha", displayName: "Alpha", supportsVision: false },
    { name: "beta", displayName: "", supportsVision: false },
  ]);
});

it("does not send account credentials to the public Cloudflare catalog and walks its pages", async () => {
  const calls = directory(
    {
      success: true,
      result: [{ model_id: "studio/one", name: "One" }],
      result_info: { page: 1, per_page: 1, total_count: 2 },
    },
    {
      success: true,
      result: [{ model_id: "studio/two" }],
      result_info: { page: 2, per_page: 1, total_count: 2 },
    },
  );
  const result = await discoverModels(vendor("cloudflare"), "llm", []);
  expect(calls).toHaveLength(2);
  expect(new URL(calls[0]!.url).pathname).toBe("/client/v4/ai/catalog/models");
  expect(new URL(calls[1]!.url).searchParams.get("page")).toBe("2");
  expect(new URL(calls[1]!.url).searchParams.get("modality")).toBe("text-generation");
  expect([...calls[0]!.headers]).toEqual([]);
  expect(result).toEqual({
    source: "public",
    items: [
      { name: "studio/one", displayName: "One", supportsVision: false },
      { name: "studio/two", displayName: "", supportsVision: false },
    ],
  });
});

it.each([
  [
    "vercel",
    [
      { id: "x", type: "language", modalities: { input: ["text", "image"] } },
      { id: "speech", type: "transcription" },
      { id: "text", type: "language", modalities: { input: ["text"] } },
    ],
    [
      { name: "x", displayName: "", supportsVision: true },
      { name: "text", displayName: "", supportsVision: false },
    ],
  ],
  [
    "lovable",
    [
      {
        id: "x",
        supported_surfaces: ["chat-completions"],
        modalities: { input: ["text", "image"] },
      },
      { id: "emb", supported_surfaces: ["embeddings"] },
      { id: "native", supported_surfaces: ["messages"] },
    ],
    [{ name: "x", displayName: "", supportsVision: true }],
  ],
] as const)(
  "uses the public %s catalog only for matching inference endpoints",
  async (provider, data, expected) => {
    const calls = directory({ data });
    const result = await discoverModels(vendor(provider), "llm", []);
    expect(calls[0]!.url).toBe(vendor(provider).baseUrl + "/models");
    expect([...calls[0]!.headers]).toEqual([]);
    expect(result).toEqual({ source: "public", items: expected });
  },
);

it("excludes known incompatible models, respecting provider metadata when available", async () => {
  directory({
    data: [
      { id: "new", architecture: { output_modalities: ["embedding"] } },
      { id: "other", architecture: { output_modalities: ["text"] } },
      { id: "gpt-6.3-astra" },
    ],
  });
  expect((await discoverModels(vendor("llmgateway"), "embedding", [])).items).toEqual([
    { name: "new", displayName: "", supportsVision: false },
  ]);
});

it.each([
  { error: "bad key" },
  { data: [{ id: "" }] },
  { data: [{ id: draft.apiKey }] },
  { data: [{ id: "test", name: "Bearer " + draft.apiKey }] },
  new Response("", { status: 302, headers: { location: "https://elsewhere.test" } }),
])("rejects malformed, redirected or credential-echoing responses", async (page) => {
  const calls = directory(page);
  await expect(discoverModels(vendor("openai"), "llm", [])).rejects.toThrow();
  expect(calls).toHaveLength(1);
});

it("rejects a repeated pagination cursor instead of publishing a partial result", async () => {
  const page = { data: [{ id: "a" }], has_more: true, last_id: "a" };
  const calls = directory(page, page);
  await expect(discoverModels(vendor("anthropic"), "llm", [])).rejects.toThrow();
  expect(calls).toHaveLength(2);
});
