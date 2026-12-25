import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, it } from "vitest";

import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness } from "../support/harness";

it("switches in order before content, records only routing metadata and never splices replies", async ({
  onTestFinished,
}) => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      const { model } = JSON.parse(body);
      requests.push(model);
      if (model === "timeout") return;
      if (model === "network") return req.socket.destroy();
      if (model === "limited" || model === "offline" || model === "denied") {
        res.writeHead(model === "limited" ? 429 : model === "offline" ? 503 : 401);
        res.end("sensitive provider response");
        return;
      }
      res.setHeader("content-type", "text/event-stream");
      const delta = (content: string) =>
        "data: " +
        JSON.stringify({
          id: "chatcmpl_test",
          object: "chat.completion.chunk",
          created: 1,
          model,
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content },
              finish_reason: model === "backup" ? "stop" : null,
            },
          ],
        }) +
        "\n\n";
      if (model === "partial" || model === "preamble") {
        res.write(delta(model === "partial" ? "partial response ".repeat(20) : ""));
        setTimeout(() => res.destroy(), 50);
        return;
      }
      res.end(delta("backup reply") + "data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => server[Symbol.asyncDispose]());
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  const h = await createApiTestHarness({ seed: true, modelAllowedHosts: [host] });
  onTestFinished(() => h.dispose());
  const admin = await h.signIn("admin", "Admin123!");
  async function register(name: string) {
    const response = await admin.json("/api/agents/models", "POST", {
      type: "llm",
      enabled: true,
      name,
      displayName: "",
      connection: {
        name,
        provider: "custom",
        baseUrl: "http://" + host + "/v1",
        accountId: "",
        gatewayId: "",
        apiKey: "test-secret",
      },
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; connectionId: string };
  }
  const backup = await register("backup");
  const offline = await register("offline");
  async function run(name: string) {
    const primary = await register(name);
    const saved = await admin.json("/api/agents/settings/scenes", "PUT", {
      chat: {
        modelId: primary.id,
        api: "chat-completions",
        reasoningEffort: null,
        fallbackModelIds: [offline.id, backup.id],
        attemptTimeoutMs: 500,
      },
      memory: null,
      evaluation: null,
      knowledge: null,
      attachmentTranscriptionModelId: null,
    });
    expect(saved.status).toBe(200);
    requests.length = 0;
    const response = await admin.json(
      "/api/agents/copilot/chat",
      "POST",
      agentTurn("thread-" + name, name),
    );
    expect(response.status).toBe(200);
    const stream = await response.text();
    const detail = await (await admin.request("/api/agent/runs/" + name)).json();
    expect(JSON.stringify(detail) + stream).not.toMatch(
      /test-secret|sensitive provider response|127\.0\.0\.1/,
    );
    return { primary, stream, detail };
  }
  for (const [name, reason] of [
    ["limited", "rateLimit"],
    ["timeout", "timeout"],
    ["network", "network"],
    ["preamble", "network"],
  ] as const) {
    const { primary, stream, detail } = await run(name);
    expect(requests).toEqual([name, "offline", "backup"]);
    expect(stream).toContain("backup reply");
    expect(stream).not.toContain("RUN_ERROR");
    expect(detail).toMatchObject({
      status: "completed",
      model: {
        modelId: backup.id,
        modelName: "backup",
        connectionId: backup.connectionId,
        api: "chat-completions",
        fallbacks: [
          { modelId: primary.id, reason },
          { modelId: offline.id, reason: "serverError" },
        ],
      },
    });
  }
  for (const name of ["denied", "partial"]) {
    const { primary, stream, detail } = await run(name);
    expect(requests).toEqual([name]);
    if (name === "partial") expect(stream).toContain("partial response");
    expect(stream).toContain("RUN_ERROR");
    expect(detail).toMatchObject({
      status: "failed",
      model: { modelId: primary.id, fallbacks: [] },
    });
  }
});
