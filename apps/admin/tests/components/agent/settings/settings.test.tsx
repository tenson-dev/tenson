// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  createRoute,
  RouterProvider,
  Outlet,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import {
  agentKnowledgeSettings,
  allowSessionModelOverrideSetting,
  agentSettingsRegistry,
} from "@tenson/shared/settings";
import { Toaster } from "@tenson/ui/components/toast";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnsavedChangesProvider } from "@/components/form/unsaved-changes";
import { SettingsPage, settingsSearch } from "@/components/system/settings-page";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, calls } = await vi.hoisted(() => import("../../../support/api-server"));
const labels = en.agent.settings.scenes;
const common = en.system.common;
const writer = [PERMISSIONS.AGENT_SETTING_READ, PERMISSIONS.AGENT_SETTING_UPDATE];
const scenesPath = "/api/agents/settings/scenes";
const catalog: ApiComponents["schemas"]["AgentSceneSettings"] = {
  scenes: null,
  reasoningEfforts: {
    c: {
      responses: ["none", "low", "medium", "high", "xhigh", "max"],
      "chat-completions": ["none", "low", "medium", "high", "xhigh", "max"],
      chatCompletionsWithTools: ["none"],
    },
  },
  models: [
    {
      id: "a",
      name: "team-chat",
      displayName: "Support",
      type: "llm",
      connectionName: "Operations",
      provider: "custom",
    },
    {
      id: "b",
      name: "team-index",
      displayName: "Knowledge",
      type: "embedding",
      connectionName: "Operations",
      provider: "custom",
    },
    {
      id: "c",
      name: "gpt-6-luna",
      displayName: "Assistant",
      type: "llm",
      connectionName: "Sales",
      provider: "openai",
    },
  ],
};
const { key } = allowSessionModelOverrideSetting;
const label = en.settings.fields.allowSessionModelOverride.label;
const capabilityKey = [
  "get",
  "/api/agents/{agentId}/capabilities",
  { params: { path: { agentId: "copilot" } } },
];

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
  server.use(api.get(scenesPath, ({ response }) => response(200).json(catalog)));
});
afterEach(() => {
  cleanup();
  unbind();
  vi.unstubAllGlobals();
});

function renderSettings(permissions: AuthzMe["permissions"], search = "", impersonated = false) {
  const authz: AuthzMe = {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["agent_reader"],
    permissions,
    dataScopes: [],
  };
  const root = createRootRoute({
    component: () => (
      <UnsavedChangesProvider>
        <Outlet />
      </UnsavedChangesProvider>
    ),
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/agent/settings",
    validateSearch: settingsSearch(agentSettingsRegistry),
    component: function Page() {
      const { group } = settings.useSearch();
      const navigate = settings.useNavigate();
      return (
        <SettingsPage
          scope="agent"
          activeGroup={group ?? "scenes"}
          impersonated={impersonated}
          onGroupChange={(group) => void navigate({ search: { group }, replace: true })}
        />
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([settings]),
    history: createMemoryHistory({ initialEntries: ["/agent/settings" + search] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(capabilityKey, { allowSessionModelOverride: true });
  client.setQueryData(["get", "/api/agents/models"], {});
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider initialAuthz={authz}>
          <RouterProvider router={router} />
          <Toaster />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function renderScenes() {
  const client = renderSettings(writer);
  await screen.findByRole("region", { name: labels.chat });
  return { client, user: userEvent.setup(), panel: within(screen.getByRole("tabpanel")) };
}

function group(configured: boolean): ApiComponents["schemas"]["SystemSettingGroup"] {
  return {
    id: "agent",
    items: [
      {
        key,
        configured,
        defaultValue: true,
        value: !configured,
        sensitive: false,
        source: configured ? "config" : "default",
        updatedByName: configured ? "Alice" : null,
        updatedAt: null,
        updatedByArchived: false,
      },
    ],
  };
}

const knowledgeGroup: ApiComponents["schemas"]["SystemSettingGroup"] = {
  id: agentKnowledgeSettings.id,
  items: agentKnowledgeSettings.settings.map(({ key, defaultValue }) => ({
    key,
    configured: false,
    defaultValue,
    value: defaultValue,
    sensitive: false,
    source: "default",
    updatedByName: null,
    updatedAt: null,
    updatedByArchived: false,
  })),
};

describe("Agent Settings (/agent/settings)", () => {
  it.each([
    { ftsEngine: "regconfig", ftsConfig: "english", parserConfigured: true, parserMode: "always" },
    { ftsEngine: "builtin", ftsConfig: null, parserConfigured: false, parserMode: "fallback" },
  ] as const)(
    "shows the read-only $ftsEngine and Document Parser status on ?group=knowledge",
    async (runtime) => {
      server.use(
        api.get("/api/agents/settings", ({ response }) =>
          response(200).json({ groups: [knowledgeGroup] }),
        ),
        api.get("/api/agents/settings/knowledge-runtime", ({ response }) =>
          response(200).json(runtime),
        ),
      );
      renderSettings([PERMISSIONS.AGENT_SETTING_READ], "?group=knowledge");
      const t = en.agent.settings.knowledgeRuntime;
      const strip = await screen.findByLabelText(t.title);
      expect(
        screen.getByRole("tab", { name: en.settings.groups.agentKnowledge, selected: true }),
      ).toBeDefined();
      expect(strip.textContent).toContain(runtime.ftsConfig ? "regconfig (english)" : "builtin");
      expect(strip.textContent).toContain(runtime.parserConfigured ? t.configured : t.unconfigured);
      expect(strip.textContent).toContain(t[runtime.parserMode]);
      expect(strip.querySelector("input,button,select,textarea")).toBeNull();
      await screen.findByText(en.system.settings.sections.agentKnowledgeRetrieval);
      expect(screen.getAllByRole("textbox")).toHaveLength(7);
      expect(screen.queryByRole("button", { name: common.save })).toBeNull();
    },
  );

  it("excludes the Knowledge Section limit from fixed chunking and refreshes Recall Test defaults", async () => {
    const patches: unknown[] = [];
    server.use(
      api.get("/api/agents/settings", ({ response }) =>
        response(200).json({ groups: [knowledgeGroup] }),
      ),
      api.get("/api/agents/settings/knowledge-runtime", ({ response }) =>
        response(200).json({
          ftsEngine: "builtin",
          ftsConfig: null,
          parserConfigured: false,
          parserMode: "fallback",
        }),
      ),
      api.patch("/api/agents/settings/{group}", async ({ request, response }) => {
        patches.push(await request.json());
        return response(200).json(knowledgeGroup);
      }),
    );
    const client = renderSettings(writer, "?group=knowledge");
    const optionsKey = ["get", "/api/agents/knowledge/options"];
    client.setQueryData(optionsKey, {});
    const fields = en.settings.fields;
    const parent = { name: fields.agentKnowledgeParentMaxChars.label };
    const input = await screen.findByRole("textbox", parent);
    fireEvent.input(input, { target: { value: "4000" } });
    fireEvent.click(
      screen.getByRole("radio", { name: fields.agentKnowledgeChunkStrategy.options.fixed }),
    );
    expect(screen.queryByRole("textbox", parent)).toBeNull();
    fireEvent.input(
      screen.getByRole("textbox", { name: fields.agentKnowledgeRetrievalTopK.label }),
      { target: { value: "9" } },
    );
    fireEvent.click(screen.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(patches).toEqual([
        { "agent.knowledge.chunkStrategy": "fixed", "agent.knowledge.retrievalTopK": 9 },
      ]),
    );
    await waitFor(() => expect(client.getQueryState(optionsKey)?.isInvalidated).toBe(true));
  });

  it("opens ?group=agent directly, saves a changed policy and confirms reset, refreshing Copilot each time", async () => {
    let current = group(false);
    const patches: unknown[] = [];
    server.use(
      api.get("/api/agents/settings", ({ response }) => response(200).json({ groups: [current] })),
      api.patch("/api/agents/settings/{group}", async ({ request, response }) => {
        patches.push(await request.json());
        current = group(true);
        return response(200).json(current);
      }),
      api.post("/api/agents/settings/{group}/reset", ({ response }) => {
        current = group(false);
        return response(200).json(current);
      }),
    );
    const client = renderSettings(writer, "?group=agent");
    const toggle = await screen.findByRole("switch", { name: label });
    expect(
      screen.getByRole("tab", { name: en.settings.groups.agent, selected: true }),
    ).toBeDefined();
    expect(calls.some(({ url }) => new URL(url).pathname === scenesPath)).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const save = screen.getByRole<HTMLButtonElement>("button", { name: en.system.common.save });
    expect(save.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await screen.findByText(/Alice/);
    expect(patches).toEqual([{ [key]: false }]);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(client.getQueryState(capabilityKey)?.isInvalidated).toBe(true);
    client.setQueryData(capabilityKey, { allowSessionModelOverride: false });
    fireEvent.click(screen.getByRole("button", { name: en.system.settings.resetGroup }));
    const dialog = await screen.findByRole("alertdialog");
    expect(calls.some(({ method }) => method === "POST")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: en.system.settings.resetConfirm }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(screen.queryByText(/Alice/)).toBeNull();
    expect(client.getQueryState(capabilityKey)?.isInvalidated).toBe(true);
    expect(
      calls.filter(({ method }) => method !== "GET").map(({ url }) => new URL(url).pathname),
    ).toEqual(["/api/agents/settings/agent", "/api/agents/settings/agent/reset"]);
  });

  it("keeps readers read-only even with System Setting update permission", async () => {
    server.use(
      api.get("/api/agents/settings", ({ response }) =>
        response(200).json({ groups: [group(true)] }),
      ),
    );
    renderSettings(
      [PERMISSIONS.AGENT_SETTING_READ, PERMISSIONS.SYSTEM_SETTING_UPDATE],
      "?group=agent",
    );
    const toggle = await screen.findByRole("switch", { name: label });
    expect(toggle.matches(":disabled, [aria-disabled=true], [data-disabled]")).toBe(true);
    expect(screen.queryByRole("button", { name: en.system.common.save })).toBeNull();
    expect(screen.queryByRole("button", { name: /Restore/ })).toBeNull();
  });

  it.each(["", "?group=agent", "?group=knowledge"])(
    "blocks Impersonation without fetching settings %s",
    async (search) => {
      renderSettings(writer, search, true);
      const title = await screen.findByText(en.agent.settings.impersonationBlockedTitle);
      expect(title.closest('[role="alert"]')).not.toBeNull();
      expect(screen.queryByRole("switch")).toBeNull();
      expect(calls).toHaveLength(0);
    },
  );

  it.each(["?group=unknown", "?group=scenes"])(
    "opens assignments for %s and protects edits when switching tabs",
    async (search) => {
      server.use(
        api.get("/api/agents/settings", ({ response }) =>
          response(200).json({ groups: [group(false)] }),
        ),
      );
      renderSettings(writer, search);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("switch", { name: labels.enableMemory }));
      const policy = screen.getByRole("tab", { name: en.settings.groups.agent });
      await user.click(policy);
      await user.click(await screen.findByRole("button", { name: "Keep editing" }));
      expect(
        screen.getByRole("switch", { name: labels.enableMemory }).getAttribute("aria-checked"),
      ).toBe("true");
      await user.click(policy);
      await user.click(await screen.findByRole("button", { name: "Discard changes" }));
      await screen.findByRole("switch", { name: label });
      expect(policy.getAttribute("aria-selected")).toBe("true");
    },
  );

  it("shows every saved assignment and disables all controls for a reader", async () => {
    const chat = { modelId: "c", api: "responses", reasoningEffort: "high" } as const;
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          models: [
            ...catalog.models,
            { ...catalog.models[0]!, id: "speech", type: "asr", displayName: "Voice" },
          ],
          scenes: {
            chat,
            memory: { ...chat, embeddingModelId: "b" },
            evaluation: { ...chat, samplePercent: 50 },
            knowledge: { embeddingModelId: "b", rerankModelId: null },
            attachmentTranscriptionModelId: "speech",
          },
        }),
      ),
    );
    renderSettings([PERMISSIONS.AGENT_SETTING_READ]);
    await screen.findByText(labels.readOnly);
    expect(screen.getAllByText(/Assistant · Sales/)).toHaveLength(3);
    expect(screen.getAllByText("High")).toHaveLength(3);
    expect(screen.getAllByText(/Knowledge · Operations/)).toHaveLength(2);
    expect(screen.getByText(/Voice · Operations/)).toBeDefined();
    expect(screen.getByRole("textbox", { name: labels.samplePercent })).toHaveProperty(
      "value",
      "50",
    );
    for (const role of ["switch", "combobox", "textbox"]) {
      for (const control of screen.getAllByRole(role))
        expect(control.matches(":disabled, [aria-disabled=true], [data-disabled]")).toBe(true);
    }
    expect(screen.queryByRole("button", { name: common.save })).toBeNull();
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([scenesPath]);
  });

  it("limits protocols by provider and saves an ordered fallback list without the primary", async () => {
    const saved: unknown[] = [];
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          models: [
            ...catalog.models,
            { ...catalog.models[0]!, id: "d", provider: "anthropic", displayName: "Claude" },
            { ...catalog.models[0]!, id: "e", provider: "gemini", displayName: "Gemini" },
          ],
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const body = await request.json();
        saved.push(body);
        return response(200).json(body);
      }),
    );
    const { user, panel } = await renderScenes();
    const chat = within(panel.getByRole("region", { name: labels.chat }));
    const select = async (name: string, option: RegExp) => {
      await user.click(chat.getByRole("combobox", { name }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await select(labels.language, /Claude/);
    expect(chat.getByText("Anthropic Messages")).toBeDefined();
    await select(labels.language, /Gemini/);
    await user.click(chat.getByRole("combobox", { name: labels.api }));
    expect(screen.queryByRole("option", { name: "Responses" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Gemini" }));
    await select(labels.fallbacks, /Support/);
    await select(labels.fallbacks, /Claude/);
    await user.click(chat.getByRole("button", { name: /Move up.*Claude/ }));
    const timeout = chat.getByRole("textbox", { name: labels.timeout });
    await user.type(timeout, "1500");
    await user.tab();
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toMatchObject([
        {
          chat: {
            modelId: "e",
            api: "gemini",
            fallbackModelIds: ["d", "a"],
            attemptTimeoutMs: 1500,
          },
        },
      ]),
    );
  });

  it("blocks saving when no language model is eligible", async () => {
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({ scenes: null, models: [], reasoningEfforts: {} }),
      ),
    );
    const { panel } = await renderScenes();
    expect(panel.getByText(labels.missing)).toBeDefined();
    expect(panel.getByRole("button", { name: common.save })).toHaveProperty("disabled", true);
  });

  it("requires explicit choices on first setup and keeps memory and evaluation optional by default", async () => {
    const saved: ApiComponents["schemas"]["AgentModelScenes"][] = [];
    server.use(
      api.get("/api/agents/settings", ({ response }) =>
        response(200).json({ groups: [group(false)] }),
      ),
      api.get(scenesPath, ({ response }) =>
        response(200).json({ ...catalog, scenes: saved.at(-1) ?? null }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const { user, panel, client } = await renderScenes();
    expect(screen.getByRole("tab", { name: labels.title, selected: true })).toBeDefined();
    expect(calls.map(({ url }) => new URL(url).pathname)).toEqual([scenesPath]);
    const memoryToggle = panel.getByRole("switch", { name: labels.enableMemory });
    const evalToggle = panel.getByRole("switch", { name: labels.enableEvaluation });
    expect(memoryToggle.getAttribute("aria-checked")).toBe("false");
    expect(evalToggle.getAttribute("aria-checked")).toBe("false");
    expect(panel.getByText(labels.memoryDisabledHint)).toBeDefined();
    expect(panel.getByText(labels.evaluationDisabledHint)).toBeDefined();
    expect(panel.getAllByText(labels.select)).toHaveLength(1);
    expect(panel.getByRole("combobox", { name: labels.speechModel })).toHaveProperty(
      "disabled",
      true,
    );
    expect(panel.getByText(labels.missingSpeechModel)).toBeDefined();
    expect(panel.queryByText(en.agent.models.debug.effort)).toBeNull();
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(panel.getAllByText(en.validation.agentModelSelectionRequired)).toHaveLength(1),
    );
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    // Turning memory on requires both its language and embedding selections.
    await user.click(memoryToggle);
    expect(panel.getAllByText(labels.select)).toHaveLength(3);
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(panel.getAllByText(en.validation.agentModelSelectionRequired)).toHaveLength(3),
    );
    expect(saved).toHaveLength(0);

    // Turning memory back off allows saving a minimal chat-only configuration.
    await user.click(memoryToggle);
    const chat = within(panel.getByRole("region", { name: labels.chat }));
    await user.click(chat.getByRole("combobox", { name: labels.language }));
    await user.click(await screen.findByRole("option", { name: /Support/ }));
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([
        {
          chat: { modelId: "a", api: "responses", reasoningEffort: null },
          memory: null,
          evaluation: null,
          knowledge: null,
          attachmentTranscriptionModelId: null,
        },
      ]),
    );
    await waitFor(() => expect(calls.filter(({ method }) => method === "GET")).toHaveLength(2));
    expect(client.getQueryState(capabilityKey)?.isInvalidated).toBe(true);
    expect(client.getQueryState(["get", "/api/agents/models"])?.isInvalidated).toBe(true);
    await waitFor(() =>
      expect(panel.getByRole("button", { name: common.save })).toHaveProperty("disabled", false),
    );
    await user.click(screen.getByRole("tab", { name: en.settings.groups.agent }));
    await screen.findByRole("switch", { name: label });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("requires an embedding model for knowledge and saves optional reranking independently", async () => {
    const saved: ApiComponents["schemas"]["AgentModelScenes"][] = [];
    const initial = {
      chat: { modelId: "a", api: "responses", reasoningEffort: null },
      memory: null,
      knowledge: null,
      evaluation: null,
      attachmentTranscriptionModelId: null,
    } as const;
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          scenes: saved.at(-1) ?? initial,
          models: [
            ...catalog.models,
            { ...catalog.models[1]!, id: "rank", type: "rerank", displayName: "Reranker" },
          ],
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const { user, panel } = await renderScenes();
    const card = within(panel.getByRole("region", { name: labels.knowledge }));
    const toggle = card.getByRole("switch", { name: labels.enableKnowledge });
    const save = panel.getByRole("button", { name: common.save });
    expect(card.getByText(labels.knowledgeDisabledHint)).toBeDefined();
    await user.click(toggle);
    expect(card.getByText(labels.knowledgeReindex)).toBeDefined();
    await user.click(save);
    await card.findByText(en.validation.agentModelSelectionRequired);
    expect(saved).toHaveLength(0);
    await user.click(card.getByRole("combobox", { name: labels.embedding }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "Knowledge · Operations",
    ]);
    await user.click(screen.getByRole("option", { name: /Knowledge/ }));
    await user.click(card.getByRole("combobox", { name: labels.rerank }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      labels.off,
      "Reranker · Operations",
    ]);
    await user.click(screen.getByRole("option", { name: /Reranker/ }));
    async function submit(knowledge: ApiComponents["schemas"]["AgentModelScenes"]["knowledge"]) {
      await user.click(save);
      await waitFor(() => expect(saved.at(-1)).toEqual({ ...initial, knowledge }));
      await waitFor(() => expect(save).toHaveProperty("disabled", false));
    }
    await submit({ embeddingModelId: "b", rerankModelId: "rank" });
    await user.click(card.getByRole("combobox", { name: labels.rerank }));
    await user.click(await screen.findByRole("option", { name: labels.off }));
    await submit({ embeddingModelId: "b", rerankModelId: null });
    await user.click(toggle);
    await submit(null);
  });

  it.each([labels.enableMemory, labels.enableKnowledge])(
    "allows chat-only setup without an embedding model and warns on %s",
    async (name) => {
      server.use(
        api.get(scenesPath, ({ response }) =>
          response(200).json({
            ...catalog,
            models: catalog.models.filter((model) => model.type !== "embedding"),
          }),
        ),
      );
      const { user, panel } = await renderScenes();
      expect(panel.queryByText(labels.missing)).toBeNull();
      expect(panel.getByRole("button", { name: common.save })).toHaveProperty("disabled", false);
      await user.click(panel.getByRole("switch", { name }));
      expect(panel.getByText(labels.missingEmbedding)).toBeDefined();
      expect(panel.getByRole("button", { name: common.save })).toHaveProperty("disabled", true);
    },
  );

  it("independently toggles memory and evaluation off and saves explicit nulls", async () => {
    const language = { modelId: "a", api: "responses", reasoningEffort: null } as const;
    const scenes = {
      chat: language,
      memory: { ...language, embeddingModelId: "b" },
      evaluation: { ...language, samplePercent: 25 },
      knowledge: null,
      attachmentTranscriptionModelId: null,
    };
    const saved: unknown[] = [];
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          scenes,
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const { user, panel } = await renderScenes();
    const memoryToggle = panel.getByRole("switch", { name: labels.enableMemory });
    const evalToggle = panel.getByRole("switch", { name: labels.enableEvaluation });
    expect(memoryToggle.getAttribute("aria-checked")).toBe("true");
    expect(evalToggle.getAttribute("aria-checked")).toBe("true");
    await user.click(memoryToggle);
    await user.click(evalToggle);
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([
        {
          chat: language,
          memory: null,
          evaluation: null,
          knowledge: null,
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
      knowledge: null,
      attachmentTranscriptionModelId: null,
    };
    const saved: unknown[] = [];
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          models: [
            ...catalog.models.filter((model) => model.type !== "embedding"),
            {
              ...catalog.models[1]!,
              id: "d",
              name: "current",
              displayName: "Current vectors",
            },
            {
              ...catalog.models[1]!,
              id: "e",
              name: "new",
              displayName: "New vectors",
            },
          ],
          scenes,
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const { user, panel } = await renderScenes();
    const memory = within(panel.getByRole("region", { name: labels.memory }));
    const select = async (label: string, option: RegExp) => {
      await user.click(memory.getByRole("combobox", { name: label }));
      await user.click(await screen.findByRole("option", { name: option }));
    };
    await select(labels.language, /Assistant/);
    await select(labels.api, /Chat Completions/);
    await select(en.agent.models.debug.effort, /High/);
    await user.click(memory.getByRole("combobox", { name: labels.embedding }));
    expect(screen.queryByRole("option", { name: /Knowledge|Assistant|Support/ })).toBeNull();
    await user.click(await screen.findByRole("option", { name: /New vectors/ }));
    expect(memory.getByText(labels.reembed)).toBeDefined();
    const memoryToggle = panel.getByRole("switch", { name: labels.enableMemory });
    await user.click(memoryToggle);
    await user.click(memoryToggle);
    expect(panel.getByText(/New vectors/)).toBeDefined();
    const evaluation = within(panel.getByRole("region", { name: labels.evaluation }));
    const percent = evaluation.getByRole("textbox", { name: labels.samplePercent });
    expect(percent).toHaveProperty("value", "25");
    await user.clear(percent);
    await user.type(percent, "0");
    await user.tab();
    const evalToggle = panel.getByRole("switch", { name: labels.enableEvaluation });
    await user.click(evalToggle);
    await user.click(evalToggle);
    expect(panel.getByRole("textbox", { name: labels.samplePercent })).toHaveProperty("value", "0");
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() => expect(saved).toHaveLength(1));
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
      knowledge: null,
      attachmentTranscriptionModelId: "speech",
    };
    const saved: unknown[] = [];
    const speech = {
      ...catalog.models[0]!,
      id: "speech",
      type: "asr",
      displayName: "Voice",
    } as const;
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          models: [...catalog.models, speech],
          scenes,
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved.push(next);
        return response(200).json(next);
      }),
    );
    const { user, panel } = await renderScenes();
    const section = within(panel.getByRole("region", { name: labels.attachmentTranscription }));
    const model = section.getByRole("combobox", { name: labels.speechModel });
    expect(section.getAllByRole("combobox")).toHaveLength(1);
    expect(model.textContent).toContain("Voice");
    await user.click(model);
    expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
      labels.off,
      "Voice · Operations",
    ]);
    await user.click(screen.getByRole("option", { name: labels.off }));
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual([{ ...scenes, attachmentTranscriptionModelId: null }]),
    );
  });

  it("requires an explicit compatible effort only for conversation tool calls", async () => {
    const choice = { modelId: "c", api: "responses", reasoningEffort: "high" } as const;
    server.use(
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          models: [
            ...catalog.models,
            { ...catalog.models[2]!, id: "d", name: "gpt-6.3-astra", displayName: "Astra" },
          ],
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
            knowledge: null,
            attachmentTranscriptionModelId: null,
          },
        }),
      ),
    );
    const { user, panel } = await renderScenes();
    const chat = within(panel.getByRole("region", { name: labels.chat }));
    const save = panel.getByRole("button", { name: common.save });
    await user.click(chat.getByRole("combobox", { name: labels.api }));
    await user.click(await screen.findByRole("option", { name: "Chat Completions" }));
    expect(save).toHaveProperty("disabled", true);
    expect(chat.getByText(labels.toolsEffort)).toBeDefined();
    await user.click(chat.getByRole("combobox", { name: en.agent.models.debug.effort }));
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual(["None"]);
    await user.click(screen.getByRole("option", { name: "None" }));
    expect(save).toHaveProperty("disabled", false);
    expect(panel.getAllByText("High")).toHaveLength(2);
    await user.click(chat.getByRole("combobox", { name: labels.language }));
    await user.click(await screen.findByRole("option", { name: /Astra/ }));
    expect(chat.queryByText(en.agent.models.debug.effort)).toBeNull();
    expect(chat.getByText(labels.toolsRequireResponses)).toBeDefined();
    expect(save).toHaveProperty("disabled", true);
    await user.click(chat.getByRole("combobox", { name: labels.api }));
    await user.click(await screen.findByRole("option", { name: "Responses" }));
    expect(save).toHaveProperty("disabled", false);
    expect(chat.getByText("Default")).toBeDefined();
  });

  it("filters reasoning per scene and clears stale choices when changing protocol or model", async () => {
    const scenes = {
      chat: { modelId: "c", api: "responses", reasoningEffort: "none" },
      memory: { modelId: "c", api: "responses", reasoningEffort: "max", embeddingModelId: "b" },
      knowledge: null,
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
      api.get(scenesPath, ({ response }) =>
        response(200).json({
          ...catalog,
          scenes,
          reasoningEfforts: {
            c: {
              responses: ["none", "low", "high", "max"],
              "chat-completions": ["low", "high", "max"],
              debug: ["low", "high", "max"],
            },
          },
        }),
      ),
      api.put(scenesPath, async ({ request, response }) => {
        const next = await request.json();
        saved = next;
        return response(200).json(next);
      }),
    );
    const { user, panel } = await renderScenes();
    const chat = within(panel.getByRole("region", { name: labels.chat }));
    const effort = () => chat.queryByRole("combobox", { name: en.agent.models.debug.effort });
    expect(panel.getAllByText(en.agent.models.debug.effort)).toHaveLength(2);
    expect(effort()?.textContent).toBe("None");
    await user.click(chat.getByRole("combobox", { name: labels.api }));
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
    await user.click(chat.getByRole("combobox", { name: labels.language }));
    await user.click(await screen.findByRole("option", { name: /Support/ }));
    expect(effort()).toBeNull();
    await user.click(panel.getByRole("button", { name: common.save }));
    await waitFor(() =>
      expect(saved).toEqual({
        ...scenes,
        chat: { modelId: "a", api: "chat-completions", reasoningEffort: null },
        evaluation: { ...scenes.evaluation, reasoningEffort: null },
      }),
    );
  });
});
it("replaces and clears the saved sandbox credential and tests the saved gateway", async () => {
  const path = "/api/agents/settings/sandbox";
  const settings: ApiComponents["schemas"]["SandboxSettings"] = {
    mode: "remote",
    endpoint: "https://sandbox.example",
    hasCredential: true,
    cpuLimit: 1,
    memoryMb: 256,
    diskMb: 128,
    timeoutMs: 10000,
    maxOutputBytes: 16384,
  };
  const updates: unknown[] = [];
  server.use(
    api.get(path, ({ response }) => response(200).json(settings)),
    api.put(path, async ({ request, response }) => {
      const update = await request.json();
      updates.push(update);
      settings.hasCredential = update.credential !== null;
      return response(200).json(settings);
    }),
    api.post("/api/agents/settings/sandbox/test", ({ response }) =>
      response(200).json({ ok: true, latencyMs: 27 }),
    ),
  );
  renderSettings(writer, "?group=sandbox");
  const password = (await screen.findByLabelText("Access token")) as HTMLInputElement;
  expect(password.value).toBe("");
  await userEvent.setup().type(password, "replacement");
  fireEvent.click(screen.getByRole("button", { name: common.save }));
  await waitFor(() =>
    expect(updates).toMatchObject([{ credential: "replacement", mode: "remote" }]),
  );
  await waitFor(() => expect(password.value).toBe(""));
  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  expect(await screen.findByText(/Connected in 27 ms/)).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "Clear saved token" }));
  fireEvent.click(screen.getByRole("button", { name: common.save }));
  await waitFor(() => expect(updates.at(-1)).toMatchObject({ credential: null }));
});
