import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@workspace/db";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import type { AgentModelScenes } from "../../src/modules/agent/models/schema";
import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness } from "../support/harness";

it("uses the saved chat, memory, embedding and evaluation connections on the next run", async ({
  onTestFinished,
}) => {
  const requests: { model: string; url?: string; authorization?: string; effort?: string }[] = [];
  const reembedded: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (part: string) => {
      body += part;
    });
    req.on("end", () => {
      const { model, reasoning_effort, reasoning, stream, input } = JSON.parse(body);
      requests.push({
        model,
        url: req.url,
        authorization: req.headers.authorization,
        effort: reasoning_effort ?? reasoning?.effort,
      });
      if (req.url === "/v1/responses") {
        res.setHeader("content-type", "text/event-stream");
        const events = [
          {
            type: "response.output_text.delta",
            item_id: "msg_1",
            content_index: 0,
            output_index: 0,
            delta: "Hello there!",
          },
          {
            type: "response.completed",
            response: {
              id: "resp_1",
              status: "completed",
              model,
              output: [],
              usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
            },
          },
        ];
        res.end(
          events
            .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
            .join(""),
        );
        return;
      }
      if (req.url === "/v1/embeddings") {
        if (model === "vector-next") reembedded.push(...input);
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            object: "list",
            model,
            data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }),
        );
        return;
      }
      const content =
        model === "extract"
          ? JSON.stringify({
              memories: [{ kind: "preference", text: "I like coffee", importance: 0.8 }],
            })
          : model === "judge"
            ? JSON.stringify({ relevance: true, tool_selection: true })
            : "Hello there!";
      const message = { role: "assistant", content };
      const result = {
        id: "chatcmpl_1",
        model,
        created: 1,
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
      if (stream) {
        res.setHeader("content-type", "text/event-stream");
        res.end(
          "data: " +
            JSON.stringify({
              ...result,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: message, finish_reason: "stop" }],
            }) +
            "\n\ndata: [DONE]\n\n",
        );
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          ...result,
          object: "chat.completion",
          choices: [{ index: 0, message, finish_reason: "stop" }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => server[Symbol.asyncDispose]());
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const scores: string[] = [];
  const h = await createApiTestHarness({
    seed: true,
    agent: {
      sampleRate: 1,
      publishScore: async (score) => {
        scores.push(score.name);
      },
    },
    modelAllowedHosts: [host],
    ollamaBaseUrl: "http://" + host,
  });
  onTestFinished(() => h.dispose());
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  const admin = await h.signIn("admin", "Admin123!");
  const chat = (id: string) => admin.json("/api/agents/copilot/chat", "POST", agentTurn(id, id));
  expect((await chat("missing")).status).toBe(503);
  expect(requests).toEqual([]);
  const path = "/api/agents/models";
  async function register(name: string, type = "chat", provider = "custom") {
    const created = await admin.json(path, "POST", {
      name,
      type,
      enabled: true,
      displayName: "",
      connection: {
        name,
        provider,
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
        apiKey: provider === "custom" ? "key-" + name : undefined,
      },
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: string }).id;
  }
  const language = async (name: string): Promise<AgentModelScenes["chat"]> => ({
    modelId: await register(name),
    api: "chat-completions",
    reasoningEffort: null,
  });
  const scenes = {
    chat: await language("chat"),
    memory: {
      ...(await language("extract")),
      embeddingModelId: await register("vector", "embedding"),
    },
    evaluation: await language("judge"),
  };
  const save = async () =>
    expect((await admin.json(path + "/scenes", "PUT", scenes)).status).toBe(200);
  await save();
  // Simulate an assignment saved before the provider stopped accepting this effort.
  await h.db
    .update(schema.agentModelAssignments)
    .set({ reasoningEffort: "high" })
    .where(eq(schema.agentModelAssignments.slot, "chat"));
  const stale = await chat("stale");
  expect(stale.status).toBe(503);
  expect(requests).toEqual([]);
  await save();
  const first = await chat("first");
  expect(first.status).toBe(200);
  expect(await first.text()).toContain("Hello there!");
  await vi.waitFor(() => expect(scores).toContain("relevance"), { timeout: 10000 });
  expect(requests).toEqual(
    expect.arrayContaining(
      ["chat", "extract", "vector", "judge"].map((model) =>
        expect.objectContaining({
          model,
          authorization: "Bearer key-" + model,
          url: model === "vector" ? "/v1/embeddings" : "/v1/chat/completions",
        }),
      ),
    ),
  );
  expect(await (await admin.request("/api/agents/memories")).json()).toMatchObject([
    { text: "I like coffee" },
  ]);
  expect(requests.every((r) => r.effort === undefined)).toBe(true);
  scenes.chat = {
    modelId: await register("gpt-oss:20b", "chat", "ollama"),
    api: "responses",
    reasoningEffort: "medium",
  };
  scenes.memory.embeddingModelId = await register("vector-next", "embedding");
  await save();
  requests.length = 0;
  expect(await (await chat("second")).text()).toContain("Hello there!");
  expect(requests.find((r) => r.model === "gpt-oss:20b")).toMatchObject({
    authorization: undefined,
    url: "/v1/responses",
    effort: "medium",
  });
  expect(requests.some((r) => r.model === "chat" || r.model === "vector")).toBe(false);
  expect(reembedded[0]).toBe("I like coffee");
});
