// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentDefinitionsConsole } from "@/components/agent/definitions/definitions-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { confirmAgentAction } from "../../../support/agent-confirmation";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["agent_operator"],
    permissions: [
      PERMISSIONS.AGENT_DEFINITION_LIST,
      PERMISSIONS.AGENT_DEFINITION_CREATE,
      PERMISSIONS.AGENT_DEFINITION_UPDATE,
      PERMISSIONS.AGENT_DEFINITION_DELETE,
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_USER_EXPORT,
    ],
    dataScopes: [],
    ...overrides,
  };
}

let unbind: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  unbind = bindTestRegionalPreferences();
});

afterEach(() => {
  cleanup();
  unbind();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderConsole({
  authz = makeAuthz(),
  impersonated = false,
}: { authz?: AuthzMe; impersonated?: boolean } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider initialAuthz={authz}>
          <AgentDefinitionsConsole impersonated={impersonated} />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

type Definition = ApiComponents["schemas"]["AgentDefinition"];
const builtin: Definition = {
  slug: "copilot",
  name: "Copilot",
  isBuiltin: true,
  description: "",
  status: "active",
  allowedRoleIds: [],
  draft: null,
  publishedVersion: {
    versionNumber: 1,
    createdAt: "2026-01-01T00:00:00Z",
    releaseNote: "",
    createdBy: null,
    rolledBackFromVersion: null,
    config: {
      modelName: null,
      bindingSnapshots: { models: {}, skills: {}, mcpServers: {}, knowledgeBases: {} },
      systemPrompt: "",
      tools: [],
      skillIds: [],
      mcpServerIds: [],
      knowledgeBaseIds: [],
      delegateAgentSlugs: [],
      maxDelegationDepth: 2,
      maxDelegationsPerRun: 5,
      stopAfterWrite: null,
      codeModeEnabled: false,
      departmentAuditSkill: false,
      modelConfig: null,
    },
  },
};
function published({
  slug,
  isBuiltin,
  name,
  description,
  status,
  allowedRoleIds,
  ...config
}: Omit<Definition, "publishedVersion" | "draft"> &
  Partial<ApiComponents["schemas"]["AgentDefinitionConfig"]>): Definition {
  return {
    slug,
    isBuiltin,
    name,
    description,
    status,
    allowedRoleIds,
    draft: null,
    publishedVersion: {
      ...builtin.publishedVersion!,
      config: { ...builtin.publishedVersion!.config, ...config },
    },
  };
}
const common = en.system.common;

it("creates an Agent with scoped resources, disables it and confirms deletion while protecting Copilot", async () => {
  let rows = [builtin];
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json(rows)),
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        agents: [
          { slug: "copilot", name: "Copilot", status: "active" },
          { slug: "ops", name: "Operations", status: "active" },
        ],
        tools: ["listRoles"],
        codeModeEnabled: true,
        sandboxEnabled: false,
        departmentAuditSkill: false,
        models: [{ id: "model-a", name: "my-model", displayName: "Assistant", provider: "openai" }],
        reasoningEfforts: {
          "model-a": { responses: ["low", "high"], "chat-completions": ["low", "high"] },
        },
        skills: [{ id: 2, name: "Checklist" }],
        knowledgeBases: [
          { id: 5, name: "Manual" },
          { id: 6, name: "Policies" },
        ],
        mcpServers: [{ id: 3, name: "Gateway" }],
        roles: [{ id: 4, name: "Analyst" }],
      }),
    ),
    api.post("/api/agents/definitions", async ({ request, response }) => {
      const created = published({
        codeModeEnabled: false,
        stopAfterWrite: null,
        ...(await request.json()),
        isBuiltin: false,
      });
      rows = [...rows, created];
      return response(201).json(created);
    }),
    api.put("/api/agents/definitions/{slug}", async ({ params, request, response }) => {
      const updated = published({
        codeModeEnabled: false,
        stopAfterWrite: null,
        ...(await request.json()),
        slug: params.slug,
        isBuiltin: false,
      });
      rows = [builtin, updated];
      return response(200).json(updated);
    }),
    api.patch("/api/agents/definitions/{slug}", async ({ params, request, response }) => {
      const patch = await request.json();
      const target = rows.find((row) => row.slug === params.slug)!;
      const updated = { ...target, ...patch };
      rows = rows.map((row) => (row.slug === params.slug ? updated : row));
      return response(200).json(updated);
    }),
    api.delete("/api/agents/definitions/{slug}", ({ params, response }) => {
      rows = rows.filter((row) => row.slug !== params.slug);
      return response(200).json({ deleted: true });
    }),
  );
  renderConsole();
  const copilotCard = await screen.findByRole("article", { name: "Copilot" });
  expect(within(copilotCard).getByText(en.agent.definitions.noResources)).toBeTruthy();
  expect(within(copilotCard).queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit Copilot(?: |$)/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
  const sheet = within(await screen.findByRole("dialog"));
  fireEvent.input(sheet.getByLabelText(/Slug/), { target: { value: "ops" } });
  fireEvent.input(sheet.getByLabelText(/Agent name/), { target: { value: "Operations" } });
  fireEvent.click(sheet.getByRole("combobox", { name: en.agent.definitions.model }));
  fireEvent.click(await screen.findByRole("option", { name: "Assistant" }));
  fireEvent.click(sheet.getByRole("combobox", { name: en.agent.models.debug.effort }));
  fireEvent.click(await screen.findByRole("option", { name: "High" }));
  expect(sheet.queryByRole("checkbox", { name: "Operations" })).toBeNull();
  fireEvent.change(sheet.getByLabelText(/Maximum depth/, { selector: "input" }), {
    target: { value: "3" },
  });
  fireEvent.change(sheet.getByLabelText(/Delegations per run/, { selector: "input" }), {
    target: { value: "8" },
  });
  for (const name of [
    en.agent.definitions.toolLabels.listRoles,
    "Checklist",
    "Gateway",
    "Analyst",
    "Manual",
    "Policies",
    "Copilot",
  ])
    fireEvent.click(sheet.getByRole("checkbox", { name }));
  fireEvent.click(sheet.getByRole("button", { name: en.agent.definitions.publish }));
  await screen.findByText("Operations");
  expect({ ...rows[1], ...rows[1]?.publishedVersion?.config }).toMatchObject({
    slug: "ops",
    modelConfig: { modelId: "model-a", api: "responses", reasoningEffort: "high" },
    tools: ["listRoles"],
    skillIds: [2],
    mcpServerIds: [3],
    knowledgeBaseIds: [5, 6],
    allowedRoleIds: [4],
    delegateAgentSlugs: ["copilot"],
    maxDelegationDepth: 3,
    maxDelegationsPerRun: 8,
  });
  const opsCard = screen.getByRole("article", { name: "Operations" });
  expect(opsCard.textContent).toContain("Tools 1");
  expect(opsCard.textContent).toContain("Knowledge bases 2");
  expect(opsCard.textContent).toContain("Skills 1");
  expect(opsCard.textContent).toContain("MCP 1");
  expect(opsCard.textContent).toContain("Subagents 1");
  fireEvent.click(within(opsCard).getByRole("button", { name: "Edit Operations (ops)" }));
  const edit = within(await screen.findByRole("dialog"));
  fireEvent.click(edit.getByRole("tab", { name: en.agent.definitions.tabBasics }));
  expect(edit.getByLabelText<HTMLInputElement>(/Slug/).disabled).toBe(true);
  fireEvent.click(edit.getByRole("radio", { name: en.agent.skills.statusDisabled }));
  fireEvent.click(edit.getByRole("button", { name: common.save }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() =>
    expect(screen.getByRole("article", { name: "Operations" }).hasAttribute("data-disabled")).toBe(
      true,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "Actions for Operations (ops)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: common.delete }));
  const confirmation = await screen.findByRole("alertdialog");
  expect(rows).toHaveLength(2);
  fireEvent.click(within(confirmation).getByRole("button", { name: common.deleteConfirm }));
  await waitFor(() => expect(screen.queryByText("Operations")).toBeNull());
  expect(rows).toEqual([builtin]);
});

it("preserves the ordered fallback models and timeout when promoting a backup to primary", async () => {
  const user = userEvent.setup();
  const labels = en.agent.settings.scenes;
  const primary = en.agent.definitions.model;
  let saved: Definition | undefined;
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json([saved ?? builtin])),
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        agents: [],
        tools: [],
        roles: [],
        skills: [],
        knowledgeBases: [],
        mcpServers: [],
        codeModeEnabled: true,
        sandboxEnabled: false,
        departmentAuditSkill: true,
        models: ["Main", "Alpha", "Beta", "Gamma"].map((name) => ({
          id: name,
          name,
          displayName: "",
          provider: "openai",
        })),
        reasoningEfforts: {},
      }),
    ),
    api.put("/api/agents/definitions/{slug}", async ({ request, response, params }) => {
      saved = published({
        codeModeEnabled: false,
        stopAfterWrite: null,
        ...(await request.json()),
        slug: params.slug,
        isBuiltin: true,
      });
      return response(200).json(saved);
    }),
  );
  renderConsole({ authz: makeAuthz({ isSuperAdmin: true }) });
  await user.click(await screen.findByRole("button", { name: "Edit Copilot (copilot)" }));
  const sheet = within(await screen.findByRole("dialog"));
  const select = async (name: string, option: string) => {
    await user.click(sheet.getByRole("combobox", { name }));
    await user.click(await screen.findByRole("option", { name: option }));
  };
  expect(sheet.queryByRole("combobox", { name: labels.fallbacks })).toBeNull();
  expect(sheet.queryByRole("textbox", { name: labels.timeout })).toBeNull();
  await select(primary, "Main");
  await select(primary, en.agent.definitions.global);
  expect(sheet.queryByRole("combobox", { name: labels.fallbacks })).toBeNull();
  await select(primary, "Main");
  await select(labels.fallbacks, "Alpha");
  await select(labels.fallbacks, "Beta");
  await select(labels.fallbacks, "Gamma");
  expect(sheet.getByRole<HTMLButtonElement>("combobox", { name: labels.fallbacks }).disabled).toBe(
    true,
  );
  await user.click(sheet.getByRole("button", { name: "Move up Beta" }));
  await user.type(sheet.getByRole("textbox", { name: labels.timeout }), "1500");
  await user.tab();
  await select(primary, "Gamma");
  expect(sheet.queryByRole("button", { name: "Remove Gamma" })).toBeNull();
  await select(labels.fallbacks, "Main");
  await user.click(sheet.getByRole("button", { name: "Remove Main" }));
  expect(sheet.getByText(en.agent.sandbox.off)).toBeTruthy();
  await user.click(sheet.getByRole("switch", { name: en.agent.sandbox.codeMode }));
  await user.click(sheet.getByRole("switch", { name: en.agent.definitions.departmentAuditSkill }));
  await user.click(sheet.getByRole("button", { name: en.agent.definitions.publish }));
  await waitFor(() =>
    expect(saved?.publishedVersion?.config).toMatchObject({
      modelConfig: {
        modelId: "Gamma",
        fallbackModelIds: ["Beta", "Alpha"],
        attemptTimeoutMs: 1500,
      },
      codeModeEnabled: true,
      departmentAuditSkill: true,
    }),
  );
});

it("keeps a list-only operator in read-only mode", async () => {
  server.use(
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        tools: [],
        agents: [],
        roles: [],
        skills: [],
        knowledgeBases: [
          { id: 5, name: "Manual" },
          { id: 6, name: "Policies" },
        ],
        mcpServers: [],
        models: [],
        reasoningEfforts: {},
        codeModeEnabled: true,
        sandboxEnabled: false,
        departmentAuditSkill: false,
      }),
    ),
    api.get("/api/agents/definitions", ({ response }) => response(200).json([builtin])),
  );
  renderConsole({ authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_DEFINITION_LIST] }) });
  await screen.findByRole("article", { name: "Copilot" });
  expect(screen.queryByRole("button", { name: "Create agent" })).toBeNull();
  expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit Copilot(?: |$)/ })).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Edit Copilot(?: |$)/ })).toBeNull();
});

it("toggles a custom agent status from the card and filters by status tab and search", async () => {
  const user = userEvent.setup();
  let rows: Definition[] = [
    builtin,
    {
      ...builtin,
      slug: "ops",
      name: "Operations",
      isBuiltin: false,
      description: "Inspects service health",
      status: "active",
    },
  ];
  const updates: Array<{ slug: string; status: string }> = [];
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json(rows)),
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        agents: [
          { slug: "copilot", name: "Copilot", status: "active" },
          { slug: "ops", name: "Operations", status: "active" },
        ],
        tools: [],
        roles: [],
        skills: [],
        knowledgeBases: [],
        mcpServers: [],
        models: [],
        reasoningEfforts: {},
        codeModeEnabled: true,
        sandboxEnabled: false,
        departmentAuditSkill: false,
      }),
    ),
    api.patch("/api/agents/definitions/{slug}", async ({ params, request, response }) => {
      const body = await request.json();
      updates.push({ slug: params.slug, status: body.status! });
      const updated = { ...rows[1]!, ...body };
      rows = [builtin, updated];
      return response(200).json(updated);
    }),
  );
  renderConsole();
  const opsCard = await screen.findByRole("article", { name: "Operations" });
  expect(opsCard.hasAttribute("data-disabled")).toBe(false);
  await user.click(within(opsCard).getByRole("switch", { name: "Disable Operations (ops)" }));
  await waitFor(() => expect(updates).toEqual([{ slug: "ops", status: "disabled" }]));
  await waitFor(() =>
    expect(screen.getByRole("article", { name: "Operations" }).hasAttribute("data-disabled")).toBe(
      true,
    ),
  );
  await user.click(screen.getByRole("tab", { name: /Disabled/ }));
  expect(screen.getByRole("article", { name: "Operations" })).toBeTruthy();
  expect(screen.queryByRole("article", { name: "Copilot" })).toBeNull();
  await user.type(screen.getByRole("textbox", { name: en.agent.definitions.search }), "missing");
  expect(screen.getByText(en.agent.definitions.noResults)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: en.agent.definitions.resetFilters }));
  expect(await screen.findByRole("article", { name: "Copilot" })).toBeTruthy();
  expect(screen.getByRole("article", { name: "Operations" })).toBeTruthy();
});

it("edits Copilot delegation without selecting itself or silently discarding an unavailable agent", async () => {
  let saved: Definition | undefined;
  server.use(
    api.get("/api/agents/definitions", ({ response }) =>
      response(200).json([saved ?? published({ ...builtin, delegateAgentSlugs: ["old"] })]),
    ),
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        agents: [
          { slug: "copilot", name: "Copilot", status: "active" },
          { slug: "report", name: "Reports", status: "active" },
        ],
        tools: [],
        roles: [],
        skills: [],
        knowledgeBases: [],
        mcpServers: [],
        models: [],
        reasoningEfforts: {},
        codeModeEnabled: true,
        sandboxEnabled: false,
        departmentAuditSkill: false,
      }),
    ),
    api.put("/api/agents/definitions/{slug}", async ({ request, response, params }) => {
      saved = published({
        codeModeEnabled: false,
        stopAfterWrite: null,
        ...(await request.json()),
        slug: params.slug,
        isBuiltin: true,
      });
      return response(200).json(saved);
    }),
  );
  renderConsole({ authz: makeAuthz({ isSuperAdmin: true }) });
  fireEvent.click(await screen.findByRole("button", { name: "Edit Copilot (copilot)" }));
  const sheet = within(await screen.findByRole("dialog"));
  expect(sheet.queryByRole("checkbox", { name: "Copilot" })).toBeNull();
  const submit = sheet.getByRole<HTMLButtonElement>("button", {
    name: en.agent.definitions.publish,
  });
  expect(submit.disabled).toBe(true);
  fireEvent.click(sheet.getByRole("checkbox", { name: /old is unavailable/ }));
  fireEvent.click(sheet.getByRole("checkbox", { name: "Reports" }));
  fireEvent.click(submit);
  await waitFor(() =>
    expect(saved?.publishedVersion?.config.delegateAgentSlugs).toEqual(["report"]),
  );
});

const emptyOptions: ApiComponents["schemas"]["AgentDefinitionOptions"] = {
  agents: [],
  tools: [],
  roles: [],
  skills: [],
  knowledgeBases: [],
  mcpServers: [],
  models: [],
  reasoningEfforts: {},
  codeModeEnabled: true,
  sandboxEnabled: false,
  departmentAuditSkill: false,
};

it("discards only the selected Agent draft after confirmation", async () => {
  const published = { ...builtin, slug: "ops", name: "Operations", isBuiltin: false };
  let current: Definition = { ...published, draft: builtin.publishedVersion!.config };
  const discarded: string[] = [];
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json([builtin, current])),
    api.get("/api/agents/definitions/options", ({ response }) => response(200).json(emptyOptions)),
    api.delete("/api/agents/definitions/{slug}/draft", ({ params, response }) => {
      discarded.push(params.slug);
      current = published;
      return response(200).json(current);
    }),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Operations (ops)" }));
  fireEvent.click(await screen.findByRole("button", { name: en.agent.definitions.discard }));
  const confirm = within(await screen.findByRole("alertdialog"));
  expect(confirm.getByRole("button", { name: "Confirm discard" })).toBeDefined();
  await confirmAgentAction("Confirm discard", en.agent.definitions.discardHint, () =>
    expect(discarded).toEqual([]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(discarded).toEqual(["ops"]);
});

it("distinguishes a draft-only agent’s disabled card from its status on first publication", async () => {
  const draft = {
    ...builtin,
    slug: "ops",
    name: "Operations",
    isBuiltin: false,
    publishedVersion: null,
    draft: builtin.publishedVersion!.config,
  };
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json([draft])),
    api.get("/api/agents/definitions/options", ({ response }) => response(200).json(emptyOptions)),
  );
  renderConsole();
  const card = within(await screen.findByRole("article", { name: "Operations" }));
  expect(card.getByRole("switch", { checked: false }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(await card.findByRole("button", { name: "Edit Operations (ops)" }));
  const sheet = within(await screen.findByRole("dialog"));
  expect(sheet.getByText(/stays disabled until first publication/)).toBeTruthy();
  fireEvent.click(sheet.getByRole("tab", { name: en.agent.definitions.tabBasics }));
  expect(sheet.getByRole("radio", { name: "Active", checked: true })).toBeTruthy();
});

it("marks the new version as published while the open history refreshes after a rollback", async () => {
  const v1 = builtin.publishedVersion!;
  const v2 = { ...v1, versionNumber: 2 };
  const v3 = { ...v1, versionNumber: 3, rolledBackFromVersion: 1 };
  let versions = [v2, v1];
  const definition = () => ({ ...builtin, publishedVersion: versions[0]! });
  // Let the list refresh first, then history. The options request keeps the sheet open until both are visible.
  const historyRefresh = Promise.withResolvers<void>();
  const optionsRefresh = Promise.withResolvers<void>();
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json([definition()])),
    api.get("/api/agents/definitions/options", async ({ response }) => {
      if (versions[0] === v3) await optionsRefresh.promise;
      return response(200).json(emptyOptions);
    }),
    api.get("/api/agents/definitions/{slug}/versions", async ({ response }) => {
      if (versions[0] === v3) await historyRefresh.promise;
      return response(200).json(versions);
    }),
    api.get("/api/agents/definitions/{slug}/diff", ({ response }) =>
      response(200).json({
        before: v1.config.bindingSnapshots,
        after: v2.config.bindingSnapshots,
        fields: [],
        systemPrompt: [],
      }),
    ),
    api.post("/api/agents/definitions/{slug}/rollback", async ({ request, response }) => {
      expect(await request.json()).toEqual({ versionNumber: 1, releaseNote: "" });
      versions = [v3, v2, v1];
      return response(200).json(definition());
    }),
  );
  renderConsole({ authz: makeAuthz({ isSuperAdmin: true }) });
  fireEvent.click(await screen.findByRole("button", { name: "Actions for Copilot (copilot)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Version history" }));
  const sheet = within(await screen.findByRole("dialog"));
  expect(await sheet.findByPlaceholderText("Reason for rollback (optional)")).toBeTruthy();
  fireEvent.click(sheet.getByRole("button", { name: "Roll back to v1" }));
  try {
    await sheet.findByRole("button", { name: "Roll back to v2" });
    historyRefresh.resolve();
    const published = await sheet.findByText("Published");
    expect(published.closest("li")?.textContent).toContain("v3");
    expect(sheet.queryByRole("button", { name: "Roll back to v3" })).toBeNull();
  } finally {
    historyRefresh.resolve();
    optionsRefresh.resolve();
  }
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

async function openRollbackDrift(hasDraft: boolean) {
  const v1 = builtin.publishedVersion!;
  const v2 = { ...v1, versionNumber: 2, releaseNote: "Retire checklist" };
  const draft = {
    ...v1.config,
    systemPrompt: "Follow the checklist",
    skillIds: [7],
    bindingSnapshots: { ...v1.config.bindingSnapshots, skills: { 7: "Checklist" } },
  };
  let current: Definition = {
    ...builtin,
    publishedVersion: v2,
    draft: hasDraft ? v2.config : null,
  };
  const loaded: unknown[] = [];
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json([current])),
    api.get("/api/agents/definitions/options", ({ response }) => response(200).json(emptyOptions)),
    api.get("/api/agents/definitions/{slug}/versions", ({ response }) =>
      response(200).json([v2, v1]),
    ),
    api.get("/api/agents/definitions/{slug}/diff", ({ response }) =>
      response(200).json({
        before: draft.bindingSnapshots,
        after: v2.config.bindingSnapshots,
        fields: [{ field: "skillIds", before: [7], after: [] }],
        systemPrompt: [{ kind: "removed", line: draft.systemPrompt }],
      }),
    ),
    api.post("/api/agents/definitions/{slug}/rollback", async ({ request, response }) => {
      expect(await request.json()).toMatchObject({ versionNumber: 1 });
      return response(409).json({
        code: "CONFLICT",
        message: "Drift",
        details: [{ field: "skillIds", reference: "7", reason: "Skill removed" }],
      });
    }),
    api.post("/api/agents/definitions/{slug}/draft/load", async ({ request, response }) => {
      loaded.push(await request.json());
      current = { ...current, draft };
      return response(200).json(current);
    }),
  );
  renderConsole({ authz: makeAuthz({ isSuperAdmin: true }) });
  fireEvent.click(await screen.findByRole("button", { name: "Actions for Copilot (copilot)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Version history" }));
  expect(await screen.findByText("Checklist")).toBeTruthy();
  expect(await screen.findByText("- Follow the checklist")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Roll back to v1" }));
  expect(await screen.findByText(/Skill removed/)).toBeTruthy();
  return { draft, loaded };
}

it("shows a historical binding and prompt diff, then opens the intact draft after rollback drift", async () => {
  const { draft, loaded } = await openRollbackDrift(false);
  fireEvent.click(screen.getByRole("button", { name: "Load draft to repair" }));
  expect(await screen.findByDisplayValue(draft.systemPrompt)).toBeTruthy();
  expect(loaded).toEqual([{ versionNumber: 1 }]);
  expect(screen.getByText(/Checklist/)).toBeTruthy();
});

it("requires confirmation before replacing the existing draft after rollback drift", async () => {
  const { draft, loaded } = await openRollbackDrift(true);
  fireEvent.click(screen.getByRole("button", { name: "Replace draft and repair" }));
  within(await screen.findByRole("alertdialog")).getByRole("button", {
    name: "Confirm replacement",
  });
  await confirmAgentAction("Confirm replacement", en.agent.definitions.discardHint, () =>
    expect(loaded).toEqual([]),
  );
  expect(await screen.findByDisplayValue(draft.systemPrompt)).toBeTruthy();
  expect(loaded).toEqual([{ versionNumber: 1 }]);
});
