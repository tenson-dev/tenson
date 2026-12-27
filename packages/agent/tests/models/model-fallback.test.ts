import { chat, type ModelMessage } from "@tanstack/ai";
import { createFallbackAdapter, type ModelCandidate } from "@tenson/agent/server";
import { expect, it } from "vitest";

import { fakeText } from "../../src/testing";

function chain() {
  const requests: string[] = [];
  const transitions: unknown[] = [];
  function model(id: string, outcome: number | Error): ModelCandidate {
    return {
      modelId: id,
      modelName: id,
      connectionId: id,
      api: "gemini",
      reasoningEffort: null,
      supportsVision: false,
      fetch: async (input) => {
        requests.push(new URL(new Request(input).url).hostname);
        if (outcome instanceof Error) throw outcome;
        return new Response(null, { status: outcome });
      },
      create(fetch) {
        const adapter = fakeText();
        adapter.setResponses([
          async ({ request }) => {
            const response = await fetch("https://" + request.model + ".example");
            if (!response.ok) throw new Error("HTTP " + response.status);
            return { text: request.model };
          },
        ]);
        return adapter;
      },
    };
  }
  function start(primary: number | Error, ...others: (number | Error)[]) {
    const adapter = createFallbackAdapter(
      model("primary", primary),
      others.map((status, i) => model("backup" + (i + 1), status)),
      null,
      async (candidate, failures) => {
        transitions.push([candidate.modelId, ...failures]);
      },
    );
    const read = (messages: ModelMessage[] = [{ role: "user", content: "hello" }]) =>
      chat({ adapter, threadId: "test", messages, debug: false, stream: false });
    return { read, adapter };
  }
  return { requests, transitions, start };
}

it("tries candidates in order, reports cumulative failures and pins continuations to the winner", async () => {
  const { requests, transitions, start } = chain();
  const { read, adapter } = start(429, 503, 200, 200);
  expect((await read()).text).toBe("backup2");
  expect(adapter.currentModel?.().modelId).toBe("backup2");
  await read();
  expect(requests).toEqual([
    "primary.example",
    "backup1.example",
    "backup2.example",
    "backup2.example",
  ]);
  const first = { modelId: "primary", reason: "rateLimit" };
  expect(transitions).toEqual([
    ["backup1", first],
    ["backup2", first, { modelId: "backup1", reason: "serverError" }],
  ]);
});

it("retries a socket failure and surfaces the final provider's failure", async () => {
  const { requests, transitions, start } = chain();
  await expect(start(new TypeError("fetch failed"), 502).read()).rejects.toThrow("HTTP 502");
  expect(requests).toEqual(["primary.example", "backup1.example"]);
  expect(transitions).toEqual([["backup1", { modelId: "primary", reason: "network" }]]);
});

it.each([400, 401, 403])("does not replay a rejected request after HTTP %i", async (status) => {
  const { requests, start } = chain();
  await expect(start(status, 200).read()).rejects.toThrow("HTTP " + status);
  expect(requests).toEqual(["primary.example"]);
});

it("never forwards an image to a text-only backup", async () => {
  const { requests, start } = chain();
  await expect(
    start(503, 200).read([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "url", value: "https://example.org/image.png" } },
        ],
      },
    ]),
  ).rejects.toThrow("HTTP 503");
  expect(requests).toEqual(["primary.example"]);
});
