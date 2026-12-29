// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRouter,
  createMemoryHistory,
  RouterContextProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createAgent } from "@ui-sdk/react/agent";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentModelsConsole } from "@/components/agent/models/models-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, calls, server } = await vi.hoisted(() => import("../../../support/api-server"));

const labels = en.agent.models;
const common = en.system.common;
const catalog: ApiComponents["schemas"]["AgentModelList"] = {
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
      api: "chat-completions",
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      reasoningEfforts: null,
      connectionId: "team",
      name: "team-chat",
      displayName: "Support",
      type: "llm",
      supportsVision: false,
      enabled: true,
    },
    {
      id: "b",
      api: null,
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      reasoningEfforts: null,
      connectionId: "team",
      name: "team-index",
      displayName: "Knowledge",
      type: "embedding",
      supportsVision: false,
      enabled: false,
    },
    {
      id: "c",
      api: "chat-completions",
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      reasoningEfforts: null,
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

function renderConsole(
  permissions: AuthzMe["permissions"] = [],
  impersonated = false,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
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
          <RouterContextProvider
            router={createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() })}
          >
            <AgentModelsConsole impersonated={impersonated} />
          </RouterContextProvider>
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
  it("closes the debugger when its connection disappears and disables creation without providers", async () => {
    const client = new QueryClient();
    const user = renderConsole(
      [PERMISSIONS.AGENT_MODEL_TEST, PERMISSIONS.AGENT_MODEL_CREATE],
      false,
      client,
    );
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.debug.title }));
    await screen.findByRole("dialog");
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, connections: [], providers: [] }),
      ),
    );
    await client.refetchQueries({ queryKey: ["get", "/api/agents/models"] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole<HTMLButtonElement>("button", { name: labels.create }).disabled).toBe(
      true,
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: labels.debug.title }).disabled,
    ).toBe(true);
  });

  it("ends editing if the selected provider disappears during a refresh", async () => {
    const client = new QueryClient();
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE], false, client);
    await user.click(await screen.findByRole("button", { name: "Edit Support (#a)" }));
    await settingsSheet(labels.edit);
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({
          ...catalog,
          providers: catalog.providers.filter((item) => item.id !== "custom"),
        }),
      ),
    );
    await client.refetchQueries({ queryKey: ["get", "/api/agents/models"] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Assistant")).toBeDefined();
  });

  it("links to Agent Settings for readers without opening an assignment sheet", async () => {
    renderConsole([PERMISSIONS.AGENT_SETTING_READ]);
    await screen.findByText("Support");
    const link = screen.getByRole("link", { name: labels.openSettings });
    expect(link.getAttribute("href")).toBe("/agent/settings");
    expect(screen.queryByRole("button", { name: en.agent.settings.scenes.title })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("invalidates assignment choices when a model is disabled without granting settings access", async () => {
    const client = new QueryClient();
    const key = ["get", "/api/agents/settings/scenes"];
    client.setQueryData(key, {});
    server.use(
      api.put("/api/agents/models/{id}", ({ response }) =>
        response(200).json({ ...catalog.items[0]!, enabled: false }),
      ),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE], false, client);
    await screen.findByText("Support");
    expect(screen.queryByRole("link", { name: labels.openSettings })).toBeNull();
    expect(screen.queryByRole("button", { name: en.agent.settings.scenes.title })).toBeNull();
    await user.click(
      within(screen.getByRole("article", { name: "Support" })).getByRole("switch", {
        name: "Disable Support (#a)",
      }),
    );
    await waitFor(() => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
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
        api: "responses",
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
        {
          connectionId: "team",
          type: "llm",
          api: "responses",
          enabled: true,
          items: items.slice(1),
        },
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
    await user.click(types.getByRole("radio", { name: labels.embedding }));
    expect(sheet.getByRole("textbox", { name: labels.inputPrice })).toBeDefined();
    expect(sheet.queryByRole("textbox", { name: labels.outputPrice })).toBeNull();
    expect(sheet.queryByRole("textbox", { name: labels.contextWindow })).toBeNull();
    await user.click(types.getByRole("radio", { name: labels.asr }));
    expect(sheet.queryByRole("textbox", { name: labels.inputPrice })).toBeNull();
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
        name: "Model actions for Assistant (#c)",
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
        name: "Edit Assistant (#c)",
      }),
    );
    const sheet = await settingsSheet(labels.edit);
    await user.click(sheet.getByLabelText(labels.connection));
    await user.click(await screen.findByRole("option", { name: "Operations" }));
    expect(sheet.getByRole("alert").textContent).toContain("Sales");
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updated).toEqual({
      api: "chat-completions",
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      name: "gpt-6-luna",
      displayName: "Assistant",
      type: "llm",
      supportsVision: true,
      enabled: true,
      connectionId: "team",
    });
  });

  it("returns to chat after switching from a single language request to an embedding and back", async () => {
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
    await screen.findByText("Support");
    await user.click(screen.getByRole("button", { name: labels.debug.title }));
    const sheet = await settingsSheet(labels.debug.title);
    await user.click(sheet.getByText(labels.debug.single));
    await user.click(sheet.getByRole("combobox", { name: labels.type }));
    await user.click(await screen.findByRole("option", { name: labels.embedding }));
    expect(sheet.getByRole("textbox", { name: /Text to embed/ })).toBeDefined();
    expect(sheet.queryByText(labels.debug.chat)).toBeNull();
    await user.click(sheet.getByRole("combobox", { name: labels.type }));
    await user.click(await screen.findByRole("option", { name: labels.llm }));
    expect(await sheet.findByRole("log")).toBeDefined();
    expect(sheet.queryByRole("button", { name: "Run test" })).toBeNull();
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
    expect(row.queryByRole("button", { name: /^Edit Knowledge(?: |$)/ })).toBeNull();
    await user.click(row.getByRole("button", { name: "Test Knowledge (#b)" }));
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
    await user.click(row.getByRole("button", { name: "Model actions for Assistant (#c)" }));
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
        name: "Model actions for Support (#a)",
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

  it("clears the window override and retains a zero rate for a language model", async () => {
    const item = {
      ...catalog.items[0]!,
      contextWindow: 4096,
      inputPricePerMillion: 5,
      outputPricePerMillion: 300,
    };
    let saved: unknown;
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, items: [item] }),
      ),
      api.put("/api/agents/models/{id}", async ({ request, response }) => {
        saved = await request.json();
        return response(200).json(item);
      }),
    );
    const user = renderConsole([PERMISSIONS.AGENT_MODEL_UPDATE]);
    await user.click(await screen.findByRole("button", { name: "Edit Support (#a)" }));
    const sheet = await settingsSheet(labels.edit);
    await user.clear(sheet.getByRole("textbox", { name: "Context window (tokens)" }));
    const input = sheet.getByRole("textbox", { name: "Input price" });
    await user.clear(input);
    await user.type(input, "0");
    await user.clear(sheet.getByRole("textbox", { name: "Output price" }));
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toMatchObject({
        contextWindow: null,
        inputPricePerMillion: 0,
        outputPricePerMillion: null,
      }),
    );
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
    await user.click(row.getByRole("button", { name: "Edit Support (#a)" }));
    const sheet = await settingsSheet(labels.edit);
    expect(sheet.getByDisplayValue("team-chat")).toBeDefined();
    expect(sheet.queryByLabelText(labels.apiKey, { exact: false })).toBeNull();
    fireEvent.input(sheet.getByLabelText(labels.displayName), {
      target: { value: "Support assistant" },
    });
    await user.click(sheet.getByRole("button", { name: common.save }));
    const renamed = {
      api: "chat-completions",
      contextWindow: null,
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      connectionId: "team",
      name: "team-chat",
      displayName: "Support assistant",
      type: "llm",
      supportsVision: false,
      enabled: true,
    };
    expect(await screen.findByText("Support assistant")).toBeDefined();
    expect(updates).toEqual([["a", renamed]]);
    await user.click(screen.getByRole("switch", { name: "Disable Support assistant (#a)" }));
    await waitFor(() =>
      expect(updates).toEqual([
        ["a", renamed],
        ["a", { ...renamed, enabled: false }],
      ]),
    );
    expect(
      await screen.findByRole("switch", { name: "Enable Support assistant (#a)" }),
    ).toBeDefined();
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
          ...catalog.items[0]!,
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
        api: "responses",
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

  it("assigns the first LLM to vacant chat without clearing knowledge", async () => {
    const scenes = {
      chat: null,
      memory: null,
      evaluation: null,
      knowledge: { embeddingModelId: "b", rerankModelId: null },
      attachmentTranscriptionModelId: null,
    };
    const saved: unknown[] = [];
    server.use(
      api.get("/api/agents/models", ({ response }) =>
        response(200).json({ ...catalog, items: [{ ...catalog.items[1]!, enabled: true }] }),
      ),
      api.post("/api/agents/models", ({ response }) =>
        response(201).json({ ...catalog.items[0]!, api: "responses" }),
      ),
      api.get("/api/agents/settings/scenes", ({ response }) =>
        response(200).json({ scenes, models: [], reasoningEfforts: {} }),
      ),
      api.put("/api/agents/settings/scenes", async ({ request, response }) => {
        const body = await request.json();
        saved.push(body);
        return response(200).json(body);
      }),
    );
    const user = renderConsole([
      PERMISSIONS.AGENT_MODEL_CREATE,
      PERMISSIONS.AGENT_SETTING_READ,
      PERMISSIONS.AGENT_SETTING_UPDATE,
    ]);
    await user.click(await screen.findByRole("button", { name: labels.create }));
    const sheet = await settingsSheet(labels.create);
    fireEvent.input(sheet.getByLabelText(labels.name, { exact: false }), {
      target: { value: "team-chat" },
    });
    await user.click(sheet.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([
        { ...scenes, chat: { modelId: "a", api: "responses", reasoningEffort: null } },
      ]),
    );
  });

  it("tests a draft against an existing connection before saving, without resubmitting credentials", async () => {
    const expected = {
      api: "responses" as const,
      contextWindow: 8192,
      inputPricePerMillion: 15000,
      outputPricePerMillion: 75000,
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
        return response(201).json({ ...catalog.items[0]!, ...expected, type: "llm", id: "d" });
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
    await user.type(sheet.getByRole("textbox", { name: labels.contextWindow }), "8192");
    await user.type(sheet.getByRole("textbox", { name: labels.inputPrice }), "15000");
    await user.type(sheet.getByRole("textbox", { name: labels.outputPrice }), "75000");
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
    renderConsole([PERMISSIONS.AGENT_MODEL_CREATE, PERMISSIONS.AGENT_SETTING_READ], true);
    expect(screen.queryByRole("link", { name: labels.openSettings })).toBeNull();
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
    expect(screen.queryByRole("link", { name: labels.openSettings })).toBeNull();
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
    await user.click(sheet.getByText("Single request"));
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
    await user.click(sheet.getByText("Single request"));
    const prompt = sheet.getByRole("textbox", { name: /Prompt/ });
    await user.type(sheet.getByRole("textbox", { name: "System prompt" }), "concise");
    for (let i = 1; i <= 7; i++) {
      fireEvent.input(prompt, { target: { value: "question-" + i } });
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
        name: "Test Knowledge (#b)",
      }),
    );
    const sheet = await settingsSheet("Model test");
    await user.click(sheet.getByText("Similarity"));
    await user.type(sheet.getByRole("textbox", { name: /Query/ }), "fruit");
    const candidates = sheet.getByRole("textbox", { name: /Candidate texts/ });
    fireEvent.input(candidates, { target: { value: "chair\n\n apple " } });
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    expect(await sheet.findByText("apple")).toBeDefined();
    fireEvent.input(candidates, { target: { value: "changed" } });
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
      if (type === "llm") await user.click(sheet.getByText("Single request"));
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
        name: "Test Assistant (#c)",
      }),
    );
    const sheet = await settingsSheet("Model test");
    await user.click(sheet.getByText("Single request"));
    await user.type(sheet.getByRole("textbox", { name: /Prompt/ }), "query");
    await user.click(sheet.getByRole("button", { name: "Run test" }));
    await sheet.findByText("Call succeeded");
    expect(sent).toEqual([{ type: "llm", input: "query", maxTokens: 1024 }]);
  });
});

type DebugEvent = ApiComponents["schemas"]["AgentModelStreamDebugEvent"];
const summary = {
  type: "done",
  ttftMs: 15,
  elapsedMs: 215,
  tokensPerSecond: 10,
  usage: { inputTokens: 6, outputTokens: 2, totalTokens: 8 },
} satisfies DebugEvent;
function eventBytes(event: DebugEvent) {
  return new TextEncoder().encode(
    "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n",
  );
}

it("renders live reasoning, Markdown and metrics, replaying only completed text until cleared", async () => {
  const requests: unknown[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  server.use(
    api.untyped.post(
      location.origin + "/api/agents/models/:id/debug/stream",
      async ({ request }) => {
        requests.push(await request.json());
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              stream = controller;
              controller.enqueue(eventBytes({ type: "reasoning", delta: "Working this out" }));
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    ),
  );
  const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
  await screen.findByText("Support");
  await user.click(screen.getByRole("button", { name: "Model test" }));
  const sheet = await settingsSheet("Model test");
  const send = async (value: string) => {
    fireEvent.input(sheet.getByRole("textbox", { name: /Prompt/ }), { target: { value } });
    await user.click(sheet.getByRole("button", { name: "Send" }));
  };
  await user.type(sheet.getByRole("textbox", { name: "System prompt" }), "Brief");
  await send("Hello");
  expect(await sheet.findByText("Working this out")).toBeDefined();
  stream!.enqueue(eventBytes({ type: "text", delta: "**Hello" }));
  stream!.enqueue(eventBytes({ type: "text", delta: " there**" }));
  expect((await sheet.findByText("Hello there")).tagName).toBe("STRONG");
  stream!.enqueue(eventBytes(summary));
  stream!.close();
  expect(await sheet.findByText("TTFT 15 ms")).toBeDefined();
  expect(sheet.getByText("Total 215 ms")).toBeDefined();
  expect(sheet.getByText("10 tokens/s")).toBeDefined();
  expect(sheet.getByText("Input tokens: 6")).toBeDefined();
  expect(sheet.getByText("Output tokens: 2")).toBeDefined();
  await send("Again");
  await waitFor(() =>
    expect(requests[1]).toMatchObject({
      api: "chat-completions",
      systemPrompt: "Brief",
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "**Hello there**" },
        { role: "user", content: "Again" },
      ],
    }),
  );
  await user.click(sheet.getByRole("button", { name: "Stop" }));
  expect(await sheet.findByText("Stopped")).toBeDefined();
  await user.click(sheet.getByRole("button", { name: "Clear" }));
  expect(sheet.queryByText("Hello there")).toBeNull();
  await send("Fresh");
  await waitFor(() =>
    expect(requests[2]).toMatchObject({ messages: [{ role: "user", content: "Fresh" }] }),
  );
});

it("compares two live models with independent histories, cancellation and clear controls", async () => {
  const calls: {
    id: string;
    body: unknown;
    signal: AbortSignal;
    stream: ReadableStreamDefaultController<Uint8Array>;
  }[] = [];
  server.use(
    api.untyped.post(
      location.origin + "/api/agents/models/:id/debug/stream",
      async ({ request, params }) => {
        const body = await request.json();
        const id = String(params.id);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(stream) {
              calls.push({ id, body, signal: request.signal, stream });
              stream.enqueue(eventBytes({ type: "text", delta: "reply-" + id }));
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    ),
  );
  const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
  await screen.findByText("Support");
  await user.click(screen.getByRole("button", { name: "Model test" }));
  const sheet = await settingsSheet("Model test");
  await user.click(sheet.getByText("A/B comparison"));
  const send = async (value: string) => {
    fireEvent.input(sheet.getByRole("textbox", { name: /Prompt/ }), { target: { value } });
    await user.click(sheet.getByRole("button", { name: "Send" }));
  };
  await user.click(sheet.getByRole("combobox", { name: "API protocol B" }));
  await user.click(await screen.findByRole("option", { name: "Responses" }));
  await user.click(sheet.getByRole("combobox", { name: "Reasoning effort B" }));
  await user.click(await screen.findByRole("option", { name: "High" }));
  await send("Same");
  expect(await sheet.findByText("reply-a")).toBeDefined();
  expect(await sheet.findByText("reply-c")).toBeDefined();
  const a = calls.find((call) => call.id === "a")!;
  const b = calls.find((call) => call.id === "c")!;
  const messages = [{ role: "user", content: "Same" }];
  expect(a.body).toMatchObject({ messages, api: "chat-completions" });
  expect(b.body).toMatchObject({ messages, api: "responses", reasoningEffort: "high" });
  await user.click(sheet.getByRole("button", { name: "Stop A" }));
  expect(a.signal.aborted).toBe(true);
  expect(b.signal.aborted).toBe(false);
  b.stream.enqueue(eventBytes(summary));
  b.stream.close();
  expect(await sheet.findByText("TTFT 15 ms")).toBeDefined();
  await user.click(sheet.getByRole("button", { name: "Clear A" }));
  expect(sheet.queryByText("reply-a")).toBeNull();
  expect(sheet.getByText("reply-c")).toBeDefined();
  await send("Next");
  await waitFor(() => expect(calls).toHaveLength(4));
  const next = { role: "user", content: "Next" };
  expect(calls.slice(2).find((call) => call.id === "a")!.body).toMatchObject({ messages: [next] });
  expect(calls.slice(2).find((call) => call.id === "c")!.body).toMatchObject({
    messages: [...messages, { role: "assistant", content: "reply-c" }, next],
  });
  await user.click(sheet.getByRole("button", { name: "Stop all" }));
  expect(calls.slice(2).every((call) => call.signal.aborted)).toBe(true);
  await user.click(sheet.getByRole("button", { name: "Clear all" }));
  expect(sheet.queryByText("TTFT 15 ms")).toBeNull();
});

it("keeps metrics with their model after swapping sides and isolates a failed comparison", async () => {
  const requests: string[] = [];
  server.use(
    api.untyped.post(location.origin + "/api/agents/models/:id/debug/stream", ({ params }) => {
      const id = String(params.id);
      requests.push(id);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            if (id === "a" && requests.length > 2)
              controller.enqueue(eventBytes({ type: "error" }));
            else {
              controller.enqueue(eventBytes({ type: "text", delta: "From " + id }));
              controller.enqueue(eventBytes({ ...summary, ttftMs: id === "a" ? 95 : 45 }));
            }
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }),
  );
  const user = renderConsole([PERMISSIONS.AGENT_MODEL_TEST]);
  await screen.findByText("Support");
  await user.click(screen.getByRole("button", { name: "Model test" }));
  const sheet = await settingsSheet("Model test");
  await user.click(sheet.getByText("A/B comparison"));
  await user.click(sheet.getByRole("combobox", { name: "Model A" }));
  await user.click(await screen.findByRole("option", { name: /Assistant/ }));
  const send = async () => {
    fireEvent.input(sheet.getByRole("textbox", { name: /Prompt/ }), { target: { value: "go" } });
    await user.click(sheet.getByRole("button", { name: "Send" }));
  };
  await send();
  const left = within(sheet.getByRole("log", { name: "Model A" }));
  const right = within(sheet.getByRole("log", { name: "Model B" }));
  expect(await left.findByText("TTFT 45 ms")).toBeDefined();
  expect(left.getByText("From c")).toBeDefined();
  expect(await right.findByText("TTFT 95 ms")).toBeDefined();
  expect(right.getByText("From a")).toBeDefined();
  await send();
  expect((await right.findByRole("alert")).textContent).toBe("Call failed");
  await waitFor(() => expect(left.getAllByText("TTFT 45 ms")).toHaveLength(2));
  expect(requests).toHaveLength(4);
});
