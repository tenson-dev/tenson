// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentModelsConsole } from "@/components/agent/models-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, calls, server } = await vi.hoisted(() => import("../../support/api-server"));

const labels = en.agent.models;
const common = en.system.common;
const catalog: ApiComponents["schemas"]["AgentModelList"] = {
  scenes: null,
  sceneModelIds: ["a", "c"],
  reasoningEfforts: {
    c: {
      responses: ["none", "low", "medium", "high", "xhigh", "max"],
      "chat-completions": ["none", "low", "medium", "high", "xhigh", "max"],
      chatCompletionsWithTools: ["none"],
      debug: ["none", "low", "medium", "high", "xhigh", "max"],
    },
  },
  items: [
    {
      id: "a",
      connectionId: "team",
      name: "team-chat",
      displayName: "Support",
      type: "llm",
      supportsVision: false,
      enabled: true,
    },
    {
      id: "b",
      connectionId: "team",
      name: "team-index",
      displayName: "Knowledge",
      type: "embedding",
      supportsVision: false,
      enabled: false,
    },
    {
      id: "c",
      connectionId: "other",
      name: "gpt-6-luna",
      displayName: "Assistant",
      type: "llm",
      supportsVision: true,
      enabled: true,
    },
  ],
  connections: [
    {
      id: "team",
      name: "Operations",
      provider: "custom",
      baseUrl: "https://gateway.example/v1",
      hasApiKey: true,
      accountId: "",
      gatewayId: "",
    },
    {
      id: "other",
      name: "Sales",
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      hasApiKey: true,
      accountId: "",
      gatewayId: "",
    },
  ],
  providers: [
    {
      id: "openai",
      directorySource: "account",
      baseUrl: "https://api.openai.com/v1",
      types: ["llm", "embedding", "asr"],
      models: [{ name: "gpt-6.3-astra", type: "llm", supportsVision: true }],
    },
    {
      id: "custom",
      directorySource: "server",
      baseUrl: "",
      types: ["llm", "embedding"],
      models: [],
    },
    {
      id: "vercel",
      directorySource: "public",
      baseUrl: "https://ai-gateway.vercel.sh/v1",
      types: ["rerank"],
      models: [{ name: "cohere/rerank-v3.5", type: "rerank", supportsVision: false }],
    },
    {
      id: "ollama",
      directorySource: "server",
      baseUrl: "http://localhost:11434/v1",
      types: ["llm", "embedding"],
      models: [
        { name: "llama3.2", type: "llm", supportsVision: false },
        { name: "embeddinggemma", type: "embedding", supportsVision: false },
      ],
    },
  ],
};

const installed = (...names: string[]) => ({
  address: "http://localhost:11434",
  version: "0.40.22",
  models: names.map((name) => ({ name, size: 1024, modified_at: "2026-11-06T12:00:00Z" })),
});

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
  server.use(
    api.get("/api/agents/models/ollama", ({ response }) =>
      response(200).json(installed("llama3.2", "embeddinggemma", "private-model")),
    ),
  );
  server.use(api.get("/api/agents/models", ({ response }) => response(200).json(catalog)));
});

afterEach(() => {
  cleanup();
  unbind();
  vi.unstubAllGlobals();
});

function renderConsole(permissions: AuthzMe["permissions"] = [], impersonated = false) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const authz: AuthzMe = {
    userId: "operator",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: [],
    permissions: [PERMISSIONS.AGENT_MODEL_LIST, ...permissions],
    dataScopes: [],
  };
  render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider initialAuthz={authz}>
          <AgentModelsConsole impersonated={impersonated} />
          <Toaster />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function settingsSheet(title: string) {
  const sheet = await screen.findByRole("dialog", { name: title });
  expect(sheet.dataset.side).toBe("right");
  return within(sheet);
}

describe("Agent Models (/agent/models)", () => {
  it("requires explicit choices on first setup and keeps memory and evaluation optional by default", async () => {
    const saved: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: catalog.items.map((model) => ({ ...model, enabled: true })),
          sceneModelIds: ["a", "b", "c"],
        }),
      ),
      api.put("/api/agents/models/scenes", async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const memoryToggle = sheet.getByRole("switch", { name: labels.scenes.enableMemory });
    const evalToggle = sheet.getByRole("switch", { name: labels.scenes.enableEvaluation });
    expect(memoryToggle.getAttribute("aria-checked")).toBe("false");
    expect(evalToggle.getAttribute("aria-checked")).toBe("false");
    expect(sheet.getByText(labels.scenes.memoryDisabledHint)).toBeDefined();
    expect(sheet.getByText(labels.scenes.evaluationDisabledHint)).toBeDefined();
    expect(sheet.getAllByText(labels.scenes.select)).toHaveLength(1);
    expect(sheet.getByRole("combobox", { name: labels.scenes.speechModel })).toHaveProperty(
      "disabled",
      true,
    );
    expect(sheet.getByText(labels.scenes.missingSpeechModel)).toBeDefined();
    expect(sheet.queryByText(labels.debug.effort)).toBeNull();
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(sheet.getAllByText(en.validation.agentModelSelectionRequired)).toHaveLength(1),
    );
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    // Turning memory on requires both its language and embedding selections.
    await user.click(memoryToggle);
    expect(sheet.getAllByText(labels.scenes.select)).toHaveLength(3);
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(sheet.getAllByText(en.validation.agentModelSelectionRequired)).toHaveLength(3),
    );
    expect(saved).toHaveLength(0);

    // Turning memory back off allows saving a minimal chat-only configuration.
    await user.click(memoryToggle);
    const chat = within(sheet.getByRole("region", { name: labels.scenes.chat }));
    await user.click(chat.getByRole("combobox", { name: labels.scenes.language }));
    await user.click(await screen.findByRole("option", { name: /Support/ }));
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([
        {
          chat: { modelId: "a", api: "responses", reasoningEffort: null },
          memory: null,
          evaluation: null,
          attachmentTranscriptionModelId: null,
        },
      ]),
    );
  });

  it("allows chat-only setup without an embedding model and warns when memory is toggled on", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    expect(sheet.queryByText(labels.scenes.missing)).toBeNull();
    expect(sheet.getByRole("button", { name: common.save })).toHaveProperty("disabled", false);
    await user.click(sheet.getByRole("switch", { name: labels.scenes.enableMemory }));
    expect(sheet.getByText(labels.scenes.missingEmbedding)).toBeDefined();
    expect(sheet.getByRole("button", { name: common.save })).toHaveProperty("disabled", true);
  });

  it("independently toggles memory and evaluation off and saves explicit nulls", async () => {
    const language = { modelId: "a", api: "responses", reasoningEffort: null } as const;
    const scenes = {
      chat: language,
      memory: { ...language, embeddingModelId: "b" },
      evaluation: { ...language, samplePercent: 25 },
      attachmentTranscriptionModelId: null,
    };
    const saved: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: catalog.items.map((item) => ({ ...item, enabled: true })),
          sceneModelIds: ["a", "b", "c"],
          scenes,
        }),
      ),
      api.put("/api/agents/models/scenes", async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const memoryToggle = sheet.getByRole("switch", { name: labels.scenes.enableMemory });
    const evalToggle = sheet.getByRole("switch", { name: labels.scenes.enableEvaluation });
    expect(memoryToggle.getAttribute("aria-checked")).toBe("true");
    expect(evalToggle.getAttribute("aria-checked")).toBe("true");
    await user.click(memoryToggle);
    await user.click(evalToggle);
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([
        {
          chat: language,
          memory: null,
          evaluation: null,
          attachmentTranscriptionModelId: null,
        },
      ]),
    );
  });

  it("saves independent memory assignments and a zero evaluation percentage", async () => {
    const language = { modelId: "a", api: "responses", reasoningEffort: null } as const;
    const scenes = {
      chat: language,
      memory: { ...language, embeddingModelId: "d" },
      evaluation: { ...language, samplePercent: 25 },
      attachmentTranscriptionModelId: null,
    };
    const saved: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: [
            ...catalog.items,
            {
              ...catalog.items[1]!,
              id: "d",
              enabled: true,
              name: "current",
              displayName: "Current vectors",
            },
            {
              ...catalog.items[1]!,
              id: "e",
              enabled: true,
              name: "new",
              displayName: "New vectors",
            },
          ],
          sceneModelIds: ["a", "c", "d", "e"],
          scenes,
        }),
      ),
      api.put("/api/agents/models/scenes", async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const memory = within(sheet.getByRole("region", { name: labels.scenes.memory }));
    const select = async (label: string, option: RegExp) => {
      await user.click(memory.getByRole("combobox", { name: label }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await select(labels.scenes.language, /Assistant/);
    await select(labels.scenes.api, /Chat Completions/);
    await select(labels.debug.effort, /High/);
    await user.click(memory.getByRole("combobox", { name: labels.scenes.embedding }));
    expect(screen.queryByRole("option", { name: /Knowledge|Assistant|Support/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /New vectors/ }));
    expect(memory.getByText(labels.scenes.reembed)).toBeDefined();
    const evaluation = within(sheet.getByRole("region", { name: labels.scenes.evaluation }));
    const percent = evaluation.getByRole("textbox", { name: labels.scenes.samplePercent });
    expect(percent).toHaveProperty("value", "25");
    await user.clear(percent);
    await user.type(percent, "0");
    await user.tab();
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saved).toEqual([
      {
        ...scenes,
        evaluation: { ...scenes.evaluation, samplePercent: 0 },
        memory: {
          modelId: "c",
          api: "chat-completions",
          reasoningEffort: "high",
          embeddingModelId: "e",
        },
      },
    ]);
  });

  it("offers only eligible speech models and saves an explicit null when transcription is cleared", async () => {
    const language = { modelId: "a", api: "responses", reasoningEffort: null } as const;
    const scenes: NonNullable<typeof catalog.scenes> = {
      chat: language,
      memory: { ...language, embeddingModelId: "b" },
      evaluation: { ...language, samplePercent: 25 },
      attachmentTranscriptionModelId: "speech",
    };
    const saved: unknown[] = [];
    const speech = {
      ...catalog.items[0]!,
      id: "speech",
      type: "asr",
      displayName: "Voice",
    } as const;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: [
            ...catalog.items.map((item) => ({ ...item, enabled: true })),
            speech,
            { ...speech, id: "ineligible", displayName: "Unsupported" },
            { ...speech, id: "disabled", displayName: "Disabled", enabled: false },
          ],
          sceneModelIds: ["a", "b", "c", "speech"],
          scenes,
        }),
      ),
      api.put("/api/agents/models/scenes", async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const section = within(
      sheet.getByRole("region", { name: labels.scenes.attachmentTranscription }),
    );
    const model = section.getByRole("combobox", { name: labels.scenes.speechModel });
    expect(section.getAllByRole("combobox")).toHaveLength(1);
    expect(model.textContent).toContain("Voice");
    await user.click(model);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      labels.scenes.off,
      "Voice · Operations",
    ]);
    await user.click(screen.getByRole("option", { name: labels.scenes.off }));
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([{ ...scenes, attachmentTranscriptionModelId: null }]),
    );
  });

  it("requires an explicit compatible effort only for conversation tool calls", async () => {
    const choice = { modelId: "c", api: "responses", reasoningEffort: "high" } as const;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: [
            ...catalog.items.map((item) => ({ ...item, enabled: true })),
            { ...catalog.items[2]!, id: "d", name: "gpt-6.3-astra", displayName: "Astra" },
          ],
          sceneModelIds: ["a", "b", "c", "d"],
          reasoningEfforts: {
            ...catalog.reasoningEfforts,
            d: {
              responses: ["low", "medium", "high", "xhigh", "max"],
              "chat-completions": ["low", "medium", "high", "xhigh", "max"],
              chatCompletionsWithTools: [],
            },
          },
          scenes: {
            chat: choice,
            memory: { ...choice, embeddingModelId: "b" },
            evaluation: { ...choice, api: "chat-completions", samplePercent: 10 },
            attachmentTranscriptionModelId: null,
          },
        }),
      ),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Assistant");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const chat = within(sheet.getByRole("region", { name: labels.scenes.chat }));
    const save = sheet.getByRole("button", { name: common.save });
    await user.click(chat.getByRole("combobox", { name: labels.scenes.api }));
    await user.click(await screen.findByRole("option", { name: "Chat Completions" }));
    expect(save).toHaveProperty("disabled", true);
    await user.click(chat.getByRole("combobox", { name: labels.debug.effort }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["None"]);
    await user.click(screen.getByRole("option", { name: "None" }));
    expect(save).toHaveProperty("disabled", false);
    expect(sheet.getAllByText("High")).toHaveLength(2);
    await user.click(chat.getByRole("combobox", { name: labels.scenes.language }));
    await user.click(await screen.findByRole("option", { name: /Astra/ }));
    expect(chat.queryByText(labels.debug.effort)).toBeNull();
    expect(save).toHaveProperty("disabled", true);
    await user.click(chat.getByRole("combobox", { name: labels.scenes.api }));
    await user.click(await screen.findByRole("option", { name: "Responses" }));
    expect(save).toHaveProperty("disabled", false);
    expect(chat.getByText("Default")).toBeDefined();
  });

  it("filters reasoning per scene and clears stale choices when changing protocol or model", async () => {
    const scenes = {
      chat: { modelId: "c", api: "responses", reasoningEffort: "none" },
      memory: { modelId: "c", api: "responses", reasoningEffort: "max", embeddingModelId: "b" },
      attachmentTranscriptionModelId: null,
      // A previously saved effort can disappear when a provider revises its model.
      evaluation: {
        modelId: "a",
        api: "chat-completions",
        reasoningEffort: "low",
        samplePercent: 10,
      },
    } as const;
    let saved: unknown;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: catalog.items.map((model) =>
            model.id === "c" ? { ...model, name: "deepseek-flash" } : { ...model, enabled: true },
          ),
          connections: [
            catalog.connections[0]!,
            {
              ...catalog.connections[1]!,
              provider: "deepseek",
              baseUrl: "https://api.deepseek.com",
            },
          ],
          scenes,
          sceneModelIds: ["a", "b", "c"],
          reasoningEfforts: {
            c: {
              responses: ["none", "low", "high", "max"],
              "chat-completions": ["low", "high", "max"],
              debug: ["low", "high", "max"],
            },
          },
        }),
      ),
      api.put("/api/agents/models/scenes", async ({ request, response }) => {
        const next = await request.json();
        saved = next;
        return response(200).json(next);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.scenes.title }));
    const sheet = await settingsSheet(labels.scenes.title);
    const chat = within(sheet.getByRole("region", { name: labels.scenes.chat }));
    const effort = () => chat.queryByRole("combobox", { name: labels.debug.effort });
    expect(sheet.getAllByText(labels.debug.effort)).toHaveLength(2);
    expect(effort()?.textContent).toBe("None");
    await user.click(chat.getByRole("combobox", { name: labels.scenes.api }));
    await user.click(await screen.findByRole("option", { name: "Chat Completions" }));
    expect(effort()?.textContent).toBe("Default");
    await user.click(effort()!);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Default",
      "Low",
      "High",
      "Maximum",
    ]);
    await user.click(screen.getByRole("option", { name: "Maximum" }));
    await user.click(chat.getByRole("combobox", { name: labels.scenes.language }));
    await user.click(await screen.findByRole("option", { name: /Support/ }));
    expect(effort()).toBeNull();
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual({
        ...scenes,
        chat: { modelId: "a", api: "chat-completions", reasoningEffort: null },
        evaluation: { ...scenes.evaluation, reasoningEffort: null },
      }),
    );
  });

  it("opens Ollama outside the model type filters and requires download Permission", async () => {
    const user = renderConsole();
    await screen.findByText("Support");
    expect(screen.queryByRole("tab", { name: "Ollama" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ollama" }));
    const sheet = await settingsSheet("Ollama");
    expect(await sheet.findByText("private-model")).toBeDefined();
    expect(sheet.queryByRole("button", { name: labels.ollama.download })).toBeNull();
  });

  it("lets keyboard users copy the Ollama address without editing it", async () => {
    const user = renderConsole();
    await user.click(screen.getByRole("button", { name: "Ollama" }));
    const sheet = await settingsSheet("Ollama");
    const address = await sheet.findByDisplayValue("http://localhost:11434");
    expect(address).toHaveProperty("readOnly", true);
    expect(
      createAgent()
        .snapshot()
        .some((entry) => entry.label === labels.ollama.address),
    ).toBe(true);

    sheet.getByRole("button", { name: labels.ollama.check }).focus();
    await user.tab();
    expect(document.activeElement).toBe(address);
    await user.keyboard("{Control>}a{/Control}");
    expect((await user.copy())?.getData("text/plain")).toBe("http://localhost:11434");
  });

  it("streams split download events and refreshes installed models after success", async () => {
    let pulled = false;
    const finish = Promise.withResolvers<void>();
    server.use(
      api.get("/api/agents/models/ollama", ({ response }) =>
        response(200).json(pulled ? installed("qwen3:4b") : installed()),
      ),
      api.untyped.post(location.origin + "/api/agents/models/ollama/pull", async ({ request }) => {
        const body = await request.json();
        if (JSON.stringify(body) !== JSON.stringify({ model: "qwen3:4b" }))
          return new Response(null, { status: 400 });
        return new Response(
          new ReadableStream({
            async start(controller) {
              const encoder = new TextEncoder();
              controller.enqueue(encoder.encode('{"status":"pulling","to'));
              controller.enqueue(encoder.encode('tal":100,"completed":34}\n'));
              await finish.promise;
              pulled = true;
              controller.enqueue(encoder.encode('{"status":"verifying"}\n{"status":"success"}\n'));
              controller.close();
            },
          }),
          { headers: { "content-type": "application/x-ndjson" } },
        );
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_PULL]);
    await user.click(screen.getByRole("button", { name: "Ollama" }));
    const sheet = await settingsSheet("Ollama");
    await sheet.findByText(labels.ollama.none);
    await user.type(sheet.getByLabelText(labels.ollama.name, { exact: false }), "qwen3:4b");
    await user.click(sheet.getByRole("button", { name: labels.ollama.download }));
    expect(await sheet.findByText(/34%/)).toBeDefined();
    finish.resolve();
    expect(await sheet.findByText("qwen3:4b")).toBeDefined();
  });

  it("does not report success or refresh when Ollama closes an unfinished pull", async () => {
    server.use(
      api.untyped.post(
        location.origin + "/api/agents/models/ollama/pull",
        () =>
          new Response('{"status":"pulling","total":10,"completed":5}\n', {
            headers: { "content-type": "application/x-ndjson" },
          }),
      ),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_PULL]);
    await user.click(screen.getByRole("button", { name: "Ollama" }));
    const sheet = await settingsSheet("Ollama");
    await sheet.findByText("private-model");
    await user.type(sheet.getByLabelText(labels.ollama.name, { exact: false }), "qwen3:4b");
    await user.click(sheet.getByRole("button", { name: labels.ollama.download }));
    expect((await sheet.findByRole("alert")).textContent).toBe(labels.ollama.failed);
    expect(calls.filter((r) => r.url.endsWith("/models/ollama"))).toHaveLength(1);
    expect(sheet.getByDisplayValue("qwen3:4b")).toBeDefined();
  });

  it("refreshes the local list and reuses the existing Ollama connection when saving", async () => {
    const localConnection = {
      ...catalog.connections[0]!,
      id: "local",
      provider: "ollama",
      name: "Ollama",
      baseUrl: "http://localhost:11434/v1",
      hasApiKey: false,
    };
    const names = ["llama3.2"];
    let created: unknown;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          connections: [...catalog.connections, localConnection],
          items: [
            ...catalog.items,
            {
              ...catalog.items[0]!,
              connectionId: "local",
              id: "local-chat",
              name: "llama3.2",
              displayName: "",
            },
          ],
        }),
      ),
      api.get("/api/agents/models/ollama", ({ response }) =>
        response(200).json(installed(...names)),
      ),
      api.post("/api/agents/models", async ({ request, response }) => {
        created = await request.json();
        return response(201).json({
          ...catalog.items[0]!,
          id: "new",
          connectionId: "local",
          name: "qwen3:4b",
          displayName: "",
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    await sheet.findByText(labels.directoryEmpty);
    names.push("qwen3:4b");
    await user.click(sheet.getByRole("button", { name: labels.refreshDirectory }));
    await waitFor(() => expect(sheet.queryByText(labels.directoryEmpty)).toBeNull());
    await user.click(sheet.getByLabelText(labels.ollama.name, { exact: false }));
    await user.click(await screen.findByRole("option", { name: "qwen3:4b" }));
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(created).toEqual({
        connectionId: "local",
        name: "qwen3:4b",
        displayName: "",
        supportsVision: false,
        enabled: true,
        type: "llm",
      }),
    );
  });

  it("discovers through the saved connection, skips existing IDs and preserves selections across search", async () => {
    const discovered: unknown[] = [];
    const saved: unknown[] = [];
    const items = [
      { name: "team-chat", displayName: "", supportsVision: false },
      { name: "first", displayName: "Alpha", supportsVision: true },
      { name: "second", displayName: "Beta", supportsVision: false },
    ];
    server.use(
      api.post("/api/agents/models/discover", async ({ request, response }) => {
        discovered.push(await request.json());
        return response(200).json({ source: "server", items });
      }),
      api.post("/api/agents/models/batch", async ({ request, response }) => {
        saved.push(await request.json());
        return response(201).json({ items: [] });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE, PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    expect(discovered).toHaveLength(0);
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    const existing = await sheet.findByRole("checkbox", { name: /team-chat/ });
    expect(
      existing.hasAttribute("disabled") || existing.getAttribute("aria-disabled") === "true",
    ).toBe(true);
    expect(discovered).toEqual([{ connectionId: "team", type: "llm" }]);
    expect(saved).toHaveLength(0);
    await user.click(sheet.getByRole("checkbox", { name: /Alpha/ }));
    fireEvent.input(sheet.getByLabelText(labels.searchDiscovered), { target: { value: "second" } });
    expect(sheet.queryByRole("checkbox", { name: /Alpha/ })).toBeNull();
    await user.click(sheet.getByRole("checkbox", { name: /Beta/ }));
    expect(sheet.getByRole<HTMLButtonElement>("button", { name: labels.testModel }).disabled).toBe(
      true,
    );
    await user.click(sheet.getByRole("button", { name: "Add 2 models" }));
    await waitFor(() =>
      expect(saved).toEqual([
        { connectionId: "team", type: "llm", enabled: true, items: items.slice(1) },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("fetches before naming a new connection and discards the result on credential or type change", async () => {
    const requests: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, items: [], connections: [] }),
      ),
      api.post("/api/agents/models/discover", async ({ request, response }) => {
        requests.push(await request.json());
        return response(200).json({
          source: "account",
          items: [{ name: "alpha", displayName: "", supportsVision: false }],
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByRole("button", { name: labels.addCard });
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    const key = sheet.getByLabelText(labels.apiKey, { exact: false });
    fireEvent.input(key, { target: { value: "draft-key" } });
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    await user.click(await sheet.findByRole("checkbox", { name: /alpha/ }));
    expect(sheet.getByText(labels.accountCatalog)).toBeDefined();
    expect(requests).toEqual([
      {
        type: "llm",
        connection: {
          provider: "openai",
          baseUrl: "https://api.openai.com/v1",
          accountId: "",
          gatewayId: "",
          apiKey: "draft-key",
        },
      },
    ]);
    fireEvent.input(sheet.getByLabelText(labels.connectionName, { exact: false }), {
      target: { value: "My account" },
    });
    expect(sheet.getByRole("checkbox", { name: /alpha/, checked: true })).toBeDefined();
    fireEvent.input(key, { target: { value: "other-key" } });
    expect(sheet.queryByRole("checkbox")).toBeNull();
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    await user.click(await sheet.findByRole("checkbox", { name: /alpha/ }));
    await user.click(sheet.getByRole("radio", { name: labels.embedding }));
    expect(sheet.queryByRole("checkbox")).toBeNull();
    expect(sheet.getByRole("button", { name: common.save })).toBeDefined();
  });

  it("keeps public catalog picks while filling credentials and never sends a key to fetch the public list", async () => {
    const lookups: unknown[] = [];
    server.use(
      api.post("/api/agents/models/discover", async ({ response, request }) => {
        lookups.push(await request.json());
        return response(200).json({
          source: "public",
          items: [{ name: "reranker", displayName: "Rank", supportsVision: false }],
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("tab", { name: /Rerank/ }));
    await user.click(screen.getByRole("button", { name: labels.addCard }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    await user.click(await sheet.findByRole("checkbox", { name: /Rank/ }));
    expect(sheet.getByText(labels.publicCatalog)).toBeDefined();
    fireEvent.input(sheet.getByLabelText(labels.apiKey, { exact: false }), {
      target: { value: "private-draft-key" },
    });
    expect(sheet.getByRole("checkbox", { name: /Rank/, checked: true })).toBeDefined();
    await user.click(sheet.getByRole("button", { name: labels.refreshDirectory }));
    await waitFor(() => expect(lookups).toHaveLength(2));
    expect(JSON.stringify(lookups)).not.toContain("private-draft-key");
    expect(sheet.getByRole("checkbox", { name: /Rank/, checked: true })).toBeDefined();
  });

  it("keeps an empty directory distinct from manual entry and prevents empty submissions", async () => {
    server.use(
      api.post("/api/agents/models/discover", ({ response }) =>
        response(200).json({ source: "server", items: [] }),
      ),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    fireEvent.input(sheet.getByLabelText(labels.name, { exact: false }), {
      target: { value: "manual-id" },
    });
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    await sheet.findByText(labels.directoryEmpty);
    expect(sheet.getByRole<HTMLButtonElement>("button", { name: "Add 0 models" }).disabled).toBe(
      true,
    );
    await user.click(sheet.getByRole("button", { name: labels.manual }));
    expect(sheet.getByDisplayValue("manual-id")).toBeDefined();
    expect(calls.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("cancels an in-flight directory lookup when switching connection sources", async () => {
    const finish = Promise.withResolvers<void>();
    server.use(
      api.post("/api/agents/models/discover", async ({ response }) => {
        await finish.promise;
        return response(200).json({
          source: "server",
          items: [{ name: "stale-model", displayName: "", supportsVision: false }],
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("button", { name: labels.discover }));
    await sheet.findByText(labels.discovering);
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    finish.resolve();
    await waitFor(() =>
      expect(
        sheet.getByRole<HTMLButtonElement>("button", { name: labels.refreshDirectory }).disabled,
      ).toBe(false),
    );
    expect(sheet.queryByText("stale-model")).toBeNull();
    expect(sheet.queryByRole("alert")).toBeNull();
  });

  it("starts from the active type and keeps compatible settings when the type changes", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("tab", { name: /Embedding/ }));
    await user.click(screen.getByRole("button", { name: labels.addCard }));
    const sheet = await settingsSheet(labels.create);
    expect(sheet.getByRole("radio", { name: labels.embedding, checked: true })).toBeDefined();
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    expect(sheet.getByRole("radio", { name: labels.embedding, checked: true })).toBeDefined();
    await user.click(await sheet.findByLabelText(labels.ollama.name, { exact: false }));
    expect(screen.queryByRole("option", { name: "llama3.2" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "embeddinggemma" }));
    await user.click(sheet.getByRole("radio", { name: labels.llm }));
    expect(sheet.getByRole("radio", { name: "Ollama", checked: true })).toBeDefined();
    expect(sheet.queryByLabelText(labels.apiKey)).toBeNull();
    expect(sheet.getByLabelText<HTMLInputElement>(labels.ollama.name, { exact: false }).value).toBe(
      "",
    );
  });

  it("shows icons and localized names for the five Chinese providers and fills the selected endpoint", async () => {
    const services = [
      [
        "bailian",
        "Alibaba Cloud Model Studio (Qwen)",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      ],
      ["ark", "Volcengine Ark (Doubao)", "https://ark.cn-beijing.volces.com/api/v3"],
      ["zhipu", "Zhipu AI (GLM)", "https://open.bigmodel.cn/api/paas/v4"],
      ["moonshot", "Moonshot AI (Kimi)", "https://api.moonshot.cn/v1"],
      ["siliconflow", "SiliconFlow", "https://api.siliconflow.cn/v1"],
    ] as const;
    const providers = services.map(([id, , baseUrl]) => ({
      id,
      baseUrl,
      directorySource: "account" as const,
      types: ["llm" as const],
      models: [],
    }));
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          items: [],
          connections: [],
          providers,
          scenes: null,
          sceneModelIds: [],
          reasoningEfforts: {},
        }),
      ),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await user.click(await screen.findByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    const picker = sheet.getByRole("combobox", { name: labels.provider });
    await user.click(picker);
    for (const [id, name] of services) {
      const option = await screen.findByRole("option", { name });
      expect(option.textContent?.startsWith(name)).toBe(true);
      const logo = option.querySelector("img");
      expect(logo?.alt).toBe("");
      expect(logo?.getAttribute("src")).toContain(`/${id}.`);
      expect(option.textContent).toContain(id === "siliconflow" ? labels.gateway : labels.direct);
    }
    await user.click(screen.getByRole("option", { name: "Volcengine Ark (Doubao)" }));
    expect(
      sheet.getByDisplayValue<HTMLInputElement>("https://ark.cn-beijing.volces.com/api/v3")
        .disabled,
    ).toBe(true);
  });

  it("filters saved connections, sources and providers by the selected model type", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    const types = within(sheet.getByRole("radiogroup", { name: labels.type }));
    expect(types.getAllByRole("radio")).toHaveLength(4);
    expect(types.getByRole("radio", { name: labels.llm, checked: true })).toBeDefined();
    await user.click(types.getByRole("radio", { name: labels.asr }));
    expect(sheet.getByLabelText(labels.connection).textContent).toContain("Sales");
    await user.click(sheet.getByLabelText(labels.connection));
    expect(screen.queryByRole("option", { name: "Operations" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(types.getByRole("radio", { name: labels.rerank }));
    expect(sheet.queryByLabelText(labels.connection)).toBeNull();
    expect(sheet.getByDisplayValue("https://ai-gateway.vercel.sh/v1")).toBeDefined();
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    expect(types.getByRole("radio", { name: labels.rerank, checked: true })).toBeDefined();
    expect(sheet.getByRole("radio", { name: labels.apiSource, checked: true })).toBeDefined();
    await user.click(sheet.getByRole("combobox", { name: labels.provider }));
    expect(await screen.findByRole("option", { name: "Vercel AI Gateway" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "OpenAI" })).toBeNull();
  });

  it("closes the right-hand settings sheet on cancel without saving an untouched draft", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toHaveLength(1);
  });

  it("keeps a modified draft in the sheet until the User confirms discarding it", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    fireEvent.input(sheet.getByLabelText(labels.displayName), { target: { value: "Draft" } });
    await user.click(sheet.getByRole("button", { name: "Cancel" }));
    const confirmation = within(await screen.findByRole("alertdialog"));
    await user.click(confirmation.getByRole("button", { name: "Keep editing" }));
    expect(sheet.getByDisplayValue("Draft")).toBeDefined();
    await user.click(sheet.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls).toHaveLength(1);
  });

  it("discards the unsaved key when switching back to an existing connection", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("radio", { name: labels.newConnection }));
    fireEvent.input(sheet.getByLabelText(labels.apiKey, { exact: false }), {
      target: { value: "temporary-key" },
    });
    await user.click(sheet.getByRole("radio", { name: labels.existing }));
    expect(sheet.queryByLabelText(labels.apiKey, { exact: false })).toBeNull();
    expect(sheet.getByLabelText(labels.connection).textContent).toContain("Operations");
    await user.click(sheet.getByRole("radio", { name: labels.newConnection }));
    expect(sheet.getByLabelText<HTMLInputElement>(labels.apiKey, { exact: false }).value).toBe("");
  });

  it("keeps the configured key when only the shared connection name changes", async () => {
    const saved: unknown[] = [];
    server.use(
      api.put("/api/agents/models/connections/{id}", async ({ request, response }) => {
        saved.push(await request.json());
        return response(200).json({ ...catalog.connections[1]!, name: "Sales renamed" });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await user.click(
      within(await screen.findByRole("article", { name: /Assistant/ })).getByRole("button", {
        name: /model actions/i,
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: labels.editConnection }));
    const sheet = await settingsSheet(labels.editConnection);
    expect(sheet.getByText(labels.keepKey)).toBeDefined();
    fireEvent.input(sheet.getByLabelText(labels.connectionName, { exact: false }), {
      target: { value: "Sales renamed" },
    });
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saved).toEqual([
      {
        provider: "openai",
        name: "Sales renamed",
        baseUrl: "https://api.openai.com/v1",
        accountId: "",
        gatewayId: "",
      },
    ]);
  });

  it("warns when switching the last model linked to a shared connection and submits only the selected connection ID", async () => {
    let updated: unknown;
    server.use(
      api.put("/api/agents/models/{id}", async ({ request, response }) => {
        updated = await request.json();
        return response(200).json({ ...catalog.items[2]!, connectionId: "team" });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await user.click(
      within(await screen.findByRole("article", { name: /Assistant/ })).getByRole("button", {
        name: "Edit Assistant",
      }),
    );
    const sheet = await settingsSheet(labels.edit);
    await user.click(sheet.getByLabelText(labels.connection));
    await user.click(await screen.findByRole("option", { name: "Operations" }));
    expect(sheet.getByRole("alert").textContent).toContain("Sales");
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updated).toEqual({
      name: "gpt-6-luna",
      displayName: "Assistant",
      type: "llm",
      supportsVision: true,
      enabled: true,
      connectionId: "team",
    });
  });

  it("opens a saved model without sending a probe and runs only on explicit input", async () => {
    const requests: unknown[] = [];
    server.use(
      api.post("/api/agents/models/{id}/debug", async ({ request, params, response }) => {
        requests.push([params.id, await request.json()]);
        return response(200).json({
          ok: true,
          elapsedMs: 32,
          response: { type: "embedding", embedding: [0.1, 0.9] },
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    const row = within(await screen.findByRole("article", { name: /Knowledge/ }));
    expect(row.queryByRole("button", { name: "Edit Knowledge" })).toBeNull();
    await user.click(row.getByRole("button", { name: "Test" }));
    const sheet = await settingsSheet("Model test");
    expect(requests).toHaveLength(0);
    const run = sheet.getByRole<HTMLButtonElement>("button", { name: "Run test" });
    expect(run.disabled).toBe(true);
    await user.type(sheet.getByRole("textbox", { name: /Text to embed/ }), "fruit");
    await user.click(run);
    expect(await sheet.findByText("Call succeeded")).toBeDefined();
    expect(sheet.getByText(/0.9/)).toBeDefined();
    expect(requests).toEqual([["b", { type: "embedding", input: "fruit" }]]);
  });

  it("warns before deleting the last model using a connection and removes it only on confirmation", async () => {
    const deleted: string[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          items: catalog.items.filter((item) => !deleted.includes(item.id)),
        }),
      ),
      api.delete("/api/agents/models/{id}", ({ params, response }) => {
        deleted.push(params.id);
        return response(200).json({ deleted: true });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_DELETE]);
    const row = within(await screen.findByRole("article", { name: /Assistant/ }));
    await user.click(row.getByRole("button", { name: /model actions/i }));
    await user.click(await screen.findByRole("menuitem", { name: common.delete }));
    const confirm = within(await screen.findByRole("alertdialog"));
    expect(confirm.getByText(/Sales/)).toBeDefined();
    expect(deleted).toEqual([]);
    await user.click(confirm.getByRole("button", { name: common.deleteConfirm }));
    await waitFor(() => expect(screen.queryByText("Assistant")).toBeNull());
    expect(deleted).toEqual(["c"]);
    expect(screen.getByText("Support")).toBeDefined();
  });

  it("lists every model affected by a shared change and requires a fresh key for a new endpoint", async () => {
    const updates: unknown[] = [];
    server.use(
      api.put("/api/agents/models/connections/{id}", async ({ request, params, response }) => {
        const body = await request.json();
        updates.push([params.id, body]);
        return response(200).json({
          ...catalog.connections[0]!,
          baseUrl: "https://next.example/v1",
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await user.click(
      within(await screen.findByRole("article", { name: /Support/ })).getByRole("button", {
        name: /model actions/i,
      }),
    );
    await user.click(await screen.findByRole("menuitem", { name: labels.editConnection }));
    const sheet = await settingsSheet(labels.editConnection);
    expect(sheet.getByText("Support")).toBeDefined();
    expect(sheet.getByText("Knowledge")).toBeDefined();
    expect(sheet.queryByText("Assistant")).toBeNull();
    const apiKey = sheet.getByLabelText<HTMLInputElement>(labels.apiKey);
    expect(apiKey.value).toBe("");
    expect(apiKey.type).toBe("password");
    fireEvent.input(apiKey, { target: { value: "key-for-old-target" } });
    fireEvent.input(sheet.getByLabelText(labels.baseUrl, { exact: false }), {
      target: { value: "https://next.example/v1" },
    });
    expect(apiKey.value).toBe("");
    await user.click(sheet.getByRole("button", { name: common.save }));
    expect(await sheet.findByText(en.validation.agentModelApiKeyRequired)).toBeDefined();
    expect(updates).toEqual([]);
    fireEvent.input(apiKey, { target: { value: "fresh-key" } });
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(updates).toEqual([
        [
          "team",
          {
            name: "Operations",
            provider: "custom",
            baseUrl: "https://next.example/v1",
            accountId: "",
            gatewayId: "",
            apiKey: "fresh-key",
          },
        ],
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("edits only the chosen model and preserves the latest model fields when disabling it", async () => {
    let current = catalog.items[0]!;
    const updates: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, items: [current, ...catalog.items.slice(1)] }),
      ),
      api.put("/api/agents/models/{id}", async ({ request, response, params }) => {
        const body = await request.json();
        updates.push([params.id, body]);
        current = { ...current, ...body };
        return response(200).json(current);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    const row = within(await screen.findByRole("article", { name: /Support/ }));
    await user.click(row.getByRole("button", { name: "Edit Support" }));
    const sheet = await settingsSheet(labels.edit);
    expect(sheet.getByDisplayValue("team-chat")).toBeDefined();
    expect(sheet.queryByLabelText(labels.apiKey, { exact: false })).toBeNull();
    fireEvent.input(sheet.getByLabelText(labels.displayName), {
      target: { value: "Support assistant" },
    });
    await user.click(sheet.getByRole("button", { name: common.save }));
    const renamed = {
      connectionId: "team",
      name: "team-chat",
      displayName: "Support assistant",
      type: "llm",
      supportsVision: false,
      enabled: true,
    };
    expect(await screen.findByText("Support assistant")).toBeDefined();
    expect(updates).toEqual([["a", renamed]]);
    await user.click(screen.getByRole("switch", { name: /Disable Support assistant/ }));
    await waitFor(() =>
      expect(updates).toEqual([
        ["a", renamed],
        ["a", { ...renamed, enabled: false }],
      ]),
    );
    expect(await screen.findByRole("switch", { name: /Enable Support assistant/ })).toBeDefined();
  });

  it("offers only installed Ollama models and discards API connection fields on source change", async () => {
    let created: unknown;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, items: [], connections: [] }),
      ),
      api.post("/api/agents/models", async ({ request, response }) => {
        created = await request.json();
        return response(201).json({
          id: "e",
          connectionId: "lab",
          name: "private-model",
          displayName: "",
          type: "llm",
          supportsVision: false,
          enabled: true,
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE]);
    await screen.findByRole("button", { name: labels.addCard });
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    expect(sheet.queryByRole("button", { name: labels.testModel })).toBeNull();
    expect(sheet.getByDisplayValue("https://api.openai.com/v1")).toBeDefined();
    fireEvent.input(sheet.getByLabelText(labels.connectionName, { exact: false }), {
      target: { value: "Lab" },
    });
    fireEvent.input(sheet.getByLabelText(labels.apiKey, { exact: false }), {
      target: { value: "draft-key" },
    });
    await user.click(sheet.getByRole("combobox", { name: labels.provider }));
    await user.click(await screen.findByRole("option", { name: labels.custom }));
    expect(sheet.getByLabelText<HTMLInputElement>(labels.apiKey).value).toBe("");
    fireEvent.input(sheet.getByLabelText(labels.apiKey), { target: { value: "custom-key" } });
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    expect(sheet.queryByDisplayValue("http://localhost:11434/v1")).toBeNull();
    expect(sheet.queryByLabelText(labels.apiKey)).toBeNull();
    expect(sheet.queryByLabelText(labels.connectionName, { exact: false })).toBeNull();
    const modelId = await sheet.findByLabelText<HTMLInputElement>(labels.ollama.name, {
      exact: false,
    });
    await user.click(modelId);
    expect(screen.queryByRole("option", { name: "embeddinggemma" })).toBeNull();
    await user.type(modelId, "private");
    await user.click(await screen.findByRole("option", { name: "private-model" }));
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(created).toEqual({
        name: "private-model",
        displayName: "",
        type: "llm",
        supportsVision: false,
        enabled: true,
        connection: {
          name: "Ollama",
          provider: "ollama",
          baseUrl: "http://localhost:11434/v1",
          accountId: "",
          gatewayId: "",
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("clears a successful draft test when changing the source after leaving a saved connection", async () => {
    server.use(
      api.post("/api/agents/models/test", ({ response }) => response(200).json({ ok: true })),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE, PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    await user.click(sheet.getByRole("radio", { name: "Ollama" }));
    await user.click(await sheet.findByLabelText(labels.ollama.name, { exact: false }));
    await user.click(await screen.findByRole("option", { name: "llama3.2" }));
    await user.click(sheet.getByRole("button", { name: labels.testModel }));
    expect(await sheet.findByText(labels.testPassed)).toBeDefined();
    await user.click(sheet.getByRole("radio", { name: labels.apiSource }));
    expect(sheet.queryByText(labels.testPassed)).toBeNull();
  });

  it("tests a draft against an existing connection before saving, without resubmitting credentials", async () => {
    const expected = {
      name: "new-chat",
      displayName: "",
      type: "llm",
      supportsVision: false,
      enabled: true,
      connectionId: "team",
    };
    const tested: unknown[] = [];
    const created: unknown[] = [];
    server.use(
      api.post("/api/agents/models/test", async ({ request, response }) => {
        tested.push(await request.json());
        return response(200).json({ ok: true });
      }),
      api.post("/api/agents/models", async ({ request, response }) => {
        created.push(await request.json());
        return response(201).json({ ...expected, type: "llm", id: "d" });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_CREATE, PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    expect(sheet.queryByLabelText(labels.apiKey, { exact: false })).toBeNull();
    fireEvent.input(sheet.getByLabelText(labels.name, { exact: false }), {
      target: { value: "new-chat" },
    });
    const testButton = sheet.getByRole("button", { name: labels.testModel });
    expect(testButton.closest('[data-slot="sheet-footer"]')).not.toBeNull();
    await user.click(testButton);
    expect(await sheet.findByText(labels.testPassed)).toBeDefined();
    expect(tested).toEqual([expected]);
    expect(created).toEqual([]);
    fireEvent.input(sheet.getByLabelText(labels.displayName), { target: { value: "Shared" } });
    expect(sheet.queryByText(labels.testPassed)).toBeNull();
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() => expect(created).toEqual([{ ...expected, displayName: "Shared" }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("blocks access during Impersonation without fetching the model catalog", () => {
    renderConsole([PERMISSIONS.AGENT_MODEL_CREATE], true);
    expect(screen.getByText(labels.impersonationBlocked)).toBeDefined();
    expect(screen.queryByRole("button", { name: labels.create })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("combines a model ID search with a type filter and restricts actions to granted Permissions", async () => {
    const user = renderConsole();
    expect(await screen.findByText("Support")).toBeDefined();
    expect(screen.getAllByText("Operations")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: labels.create })).toBeNull();
    expect(screen.queryByRole("button", { name: /model actions/i })).toBeNull();
    expect(screen.queryByRole("button", { name: labels.debug.title })).toBeNull();
    expect(screen.queryByRole("button", { name: labels.scenes.title })).toBeNull();
    expect(screen.getByRole("tab", { name: /All 3/ })).toBeDefined();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.input(screen.getByLabelText(labels.search), { target: { value: "team-" } });
    await waitFor(() => expect(screen.queryByText("Assistant")).toBeNull());
    expect(screen.getByText("Knowledge")).toBeDefined();
    await user.click(screen.getByRole("tab", { name: /Embedding 1/ }));
    await waitFor(() => expect(screen.queryByText("Support")).toBeNull());
    expect(screen.getByText("Knowledge")).toBeDefined();
  });
});

describe("Interactive model tests", () => {
  it("offers only the test protocol's efforts and drops the override on model switch", async () => {
    const sent: unknown[] = [];
    server.use(
      api.post("/api/agents/models/{id}/debug", async ({ request, response }) => {
        sent.push(await request.json());
        return response(200).json({
          ok: true,
          elapsedMs: 1,
          response: { type: "llm", text: "ok" },
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: "Model test" }));
    const sheet = await settingsSheet("Model test");
    const effort = () => sheet.queryByRole("combobox", { name: "Reasoning effort" });
    const switchTo = async (name: RegExp) => {
      await user.click(sheet.getByRole("combobox", { name: "Model" }));
      await user.click(await screen.findByRole("option", { name }));
    };
    expect(effort()).toBeNull();
    await switchTo(/Assistant/);
    await user.click(effort()!);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      "Default",
      "None",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Maximum",
    ]);
    await user.click(screen.getByRole("option", { name: "Maximum" }));
    await user.type(sheet.getByRole("textbox", { name: /Prompt/ }), "go");
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    await waitFor(() => expect(sent[0]).toMatchObject({ reasoningEffort: "max" }));
    await switchTo(/Support/);
    expect(effort()).toBeNull();
    await user.type(sheet.getByRole("textbox", { name: /Prompt/ }), "again");
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).not.toHaveProperty("reasoningEffort");
    await switchTo(/Assistant/);
    expect(effort()?.textContent).toBe("Default");
  });

  it("runs independent chat prompts, keeps the last six previews and clears them on model change", async () => {
    const sent: unknown[] = [];
    server.use(
      api.post("/api/agents/models/{id}/debug", async ({ request, response }) => {
        sent.push(await request.json());
        return response(200).json({
          ok: true,
          elapsedMs: 24,
          response: {
            type: "llm",
            text: "answer-" + sent.length,
            inputTokens: 4,
            outputTokens: 2,
          },
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: "Model test" }));
    const sheet = await settingsSheet("Model test");
    const prompt = sheet.getByRole("textbox", { name: /Prompt/ });
    await user.type(sheet.getByRole("textbox", { name: "System prompt" }), "concise");
    for (let i = 1; i <= 7; i++) {
      fireEvent.change(prompt, { target: { value: "question-" + i } });
      await user.click(sheet.getByRole("button", { name: "Run test" }));
      expect(await sheet.findByText(new RegExp("answer-" + i))).toBeDefined();
    }
    expect(sent[6]).toEqual({
      type: "llm",
      input: "question-7",
      systemPrompt: "concise",
      maxTokens: 1024,
      temperature: 0.7,
      topP: 1,
    });
    expect(sheet.queryByRole("button", { name: "Run 1" })).toBeNull();
    await user.click(sheet.getByRole("button", { name: "Run 2" }));
    expect(sheet.getByText(/answer-2/)).toBeDefined();
    await user.click(sheet.getByRole("tab", { name: "Request preview" }));
    expect(sheet.getByText(/question-2/)).toBeDefined();
    await user.click(sheet.getByRole("combobox", { name: "Model" }));
    await user.click(await screen.findByRole("option", { name: /Assistant/ }));
    expect(sheet.queryByText(/question-2/)).toBeNull();
    expect(sheet.queryByText("History")).toBeNull();
  });

  it("switches to similarity and shows ranked candidates from the submitted snapshot", async () => {
    const sent: unknown[] = [];
    server.use(
      api.post("/api/agents/models/{id}/debug", async ({ request, response }) => {
        sent.push(await request.json());
        return response(200).json({
          ok: true,
          elapsedMs: 20,
          response: {
            type: "similarity",
            dimension: 3,
            results: [
              { index: 1, score: 0.9 },
              { index: 0, score: -0.1 },
            ],
          },
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    await user.click(
      within(await screen.findByRole("article", { name: "Knowledge" })).getByRole("button", {
        name: "Test",
      }),
    );
    const sheet = await settingsSheet("Model test");
    await user.click(sheet.getByText("Similarity"));
    await user.type(sheet.getByRole("textbox", { name: /Query/ }), "fruit");
    const candidates = sheet.getByRole("textbox", { name: /Candidate texts/ });
    fireEvent.change(candidates, { target: { value: "chair\n\n apple " } });
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    expect(await sheet.findByText("apple")).toBeDefined();
    fireEvent.change(candidates, { target: { value: "changed" } });
    expect(sheet.getAllByRole("listitem")[0]!.textContent).toContain("apple");
    expect(sent).toEqual([{ type: "embedding", input: "fruit", documents: ["chair", "apple"] }]);
  });

  it.each([
    {
      type: "llm",
      supportsVision: true,
      label: "Image",
      mime: "image/png",
      name: "cat.png",
      key: "image",
    },
    {
      type: "asr",
      supportsVision: false,
      label: "Audio",
      mime: "audio/wav",
      name: "sample.wav",
      key: "audio",
    },
  ] as const)(
    "sends $type media only after selection and omits bytes from previews",
    async ({ type, supportsVision, label, mime, name, key }) => {
      const sent: unknown[] = [];
      const item = { ...catalog.items[0]!, type, supportsVision };
      server.use(
        api.get("/api/agents/models", ({ response }) =>
          response(200).json({ ...catalog, items: [item] }),
        ),
        api.post("/api/agents/models/{id}/debug", async ({ request, response }) => {
          sent.push(await request.json());
          return response(200).json({ ok: false, error: "upstream", status: 401, elapsedMs: 28 });
        }),
      );
      const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
      await screen.findByText("Support");
      await user.click(screen.getByRole("button", { name: "Model test" }));
      const sheet = await settingsSheet("Model test");
      expect(sheet.getByRole("button", { name: new RegExp("^" + label) })).toBeDefined();
      const file = screen.getByRole("dialog").querySelector<HTMLInputElement>("input[type=file]")!;
      const run = sheet.getByRole<HTMLButtonElement>("button", { name: "Run test" });
      expect(run.disabled).toBe(true);
      fireEvent.change(file, {
        target: { files: [new File([new Uint8Array(1048577)], name, { type: mime })] },
      });
      expect(run.disabled).toBe(true);
      expect(sheet.getByRole("alert").textContent).toContain("1 MB");
      fireEvent.change(file, { target: { files: [new File(["test"], name, { type: mime })] } });
      await waitFor(() => expect(run.disabled).toBe(false));
      await user.click(run);
      expect(await sheet.findByText(/HTTP 401/)).toBeDefined();
      expect(sent).toEqual([
        {
          type,
          [key]: { data: "dGVzdA==", mime },
          ...(type === "llm" ? { maxTokens: 1024, temperature: 0.7, topP: 1 } : {}),
        },
      ]);
      await user.click(sheet.getByRole("tab", { name: "Request preview" }));
      expect(sheet.getByText(new RegExp(name), { selector: "pre" })).toBeDefined();
      expect(sheet.queryByText(/dGVzdA==/)).toBeNull();
      await user.click(sheet.getByRole("button", { name: new RegExp("Remove " + name) }));
      expect(run.disabled).toBe(true);
    },
  );

  it("leaves provider-specific sampling parameters unset for an OpenAI model", async () => {
    const sent: unknown[] = [];
    server.use(
      api.post("/api/agents/models/{id}/debug", async ({ request, response }) => {
        sent.push(await request.json());
        return response(200).json({
          ok: true,
          elapsedMs: 25,
          response: { type: "llm", text: "ok" },
        });
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    await user.click(
      within(await screen.findByRole("article", { name: "Assistant" })).getByRole("button", {
        name: "Test",
      }),
    );
    const sheet = await settingsSheet("Model test");
    await user.type(sheet.getByRole("textbox", { name: /Prompt/ }), "query");
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    await sheet.findByText("Call succeeded");
    expect(sent).toEqual([{ type: "llm", input: "query", maxTokens: 1024 }]);
  });
});
