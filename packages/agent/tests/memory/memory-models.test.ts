import { afterEach, expect, it, vi } from "vitest";

import { createMemoryModels } from "../../src/server/memory/models";
import { fakeText } from "../../src/testing";

const gateway = {
  model: "custom-embedding",
  baseURL: "https://provider.test/v1",
  apiKey: "test-key",
};
const owner = { userId: "alice", deptId: null };
afterEach(() => {
  vi.unstubAllGlobals();
});

it("uses the configured gateway for embeddings and the chat adapter for structured facts, metering both", async () => {
  const adapter = fakeText();
  const memories = [{ kind: "preference", text: "偏好无糖咖啡", importance: 0.8 }];
  adapter.structuredOutput = async () => ({
    data: { memories },
    rawText: JSON.stringify({ memories }),
    usage: { promptTokens: 6, completionTokens: 3, totalTokens: 9 },
  });
  const record = vi.fn();
  const models = createMemoryModels(adapter, gateway, "copilot", {
    admit: async () => ({ status: 200 }),
    record,
  })(owner);
  const request = vi.fn(async () =>
    Response.json({
      object: "list",
      model: "custom-embedding",
      data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
      usage: { prompt_tokens: 3, total_tokens: 3 },
    }),
  );
  vi.stubGlobal("fetch", request);
  expect(await models.extract("我喜欢不加糖的咖啡")).toEqual(memories);
  expect(await models.embed("咖啡")).toEqual([1, 0]);
  const decision = { action: "UPDATE", targets: [0] };
  adapter.structuredOutput = async () => ({
    data: decision,
    rawText: JSON.stringify(decision),
    usage: { promptTokens: 12, completionTokens: 4, totalTokens: 16 },
  });
  expect(
    await models.decide(
      "以后喝咖啡不加糖",
      { kind: "preference", text: "偏好无糖咖啡", importance: 0.8 },
      ["咖啡要加糖"],
    ),
  ).toEqual(decision);
  expect(request).toHaveBeenCalledWith(
    "https://provider.test/v1/embeddings",
    expect.objectContaining({ body: expect.stringContaining("custom-embedding") }),
  );
  expect(
    record.mock.calls.map(([usage]) => [usage.metadata.activity, usage.metricCode, usage.quantity]),
  ).toEqual([
    ["memory.extract", "ai.requests", 1n],
    ["memory.extract", "ai.tokens", 9n],
    ["memory.embed", "ai.requests", 1n],
    ["memory.embed", "ai.tokens", 3n],
    ["memory.decide", "ai.requests", 1n],
    ["memory.decide", "ai.tokens", 16n],
  ]);
});

it("does not send text to either model when quota admission fails", async () => {
  const adapter = fakeText();
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const extract = vi.spyOn(adapter, "structuredOutput");
  const models = createMemoryModels(adapter, gateway, "copilot", {
    admit: async () => ({ status: 402 }),
    record: vi.fn(),
  })(owner);
  await expect(models.extract("私密消息")).rejects.toThrow("quota");
  await expect(models.embed("私密消息")).rejects.toThrow("quota");
  expect(request).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
});

it("includes the gateway in the vector space and normalizes the endpoint", () => {
  const model = (baseURL: string, gatewayId: string) =>
    createMemoryModels(fakeText(), { ...gateway, baseURL, gatewayId }, "copilot")(owner)
      .embeddingModel;
  expect(model(gateway.baseURL + "/", "a")).toBe(model(gateway.baseURL, "a"));
  expect(model(gateway.baseURL, "a")).not.toBe(model(gateway.baseURL, "b"));
});

it("does not meter or call a model after cancellation", async () => {
  const adapter = fakeText();
  const extract = vi.spyOn(adapter, "structuredOutput");
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const record = vi.fn();
  const models = createMemoryModels(adapter, gateway, "copilot", {
    admit: async () => ({ status: 200 }),
    record,
  })(owner);
  const signal = AbortSignal.abort();
  await expect(models.extract("private text", signal)).rejects.toMatchObject({
    phase: "reconcile",
    code: "aborted",
  });
  await expect(models.embed("private text", { signal })).rejects.toMatchObject({
    phase: "recall",
    code: "aborted",
  });
  expect(record).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
