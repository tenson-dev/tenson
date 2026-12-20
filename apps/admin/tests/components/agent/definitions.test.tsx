// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentDefinitionsConsole } from "@/components/agent/definitions-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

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
  systemPrompt: "",
  status: "active",
  tools: [],
  skillIds: [],
  mcpServerIds: [],
  knowledgeBaseIds: [],
  allowedRoleIds: [],
  departmentAuditSkill: false,
  modelConfig: null,
};
const common = en.system.common;

it("creates an Agent with scoped resources, disables it and confirms deletion while protecting Copilot", async () => {
  let rows = [builtin];
  server.use(
    api.get("/api/agents/definitions", ({ response }) => response(200).json(rows)),
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        tools: ["listRoles"],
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
      const created = { ...(await request.json()), isBuiltin: false };
      rows = [...rows, created];
      return response(201).json(created);
    }),
    api.put("/api/agents/definitions/{slug}", async ({ params, request, response }) => {
      const updated = { ...(await request.json()), slug: params.slug, isBuiltin: false };
      rows = [builtin, updated];
      return response(200).json(updated);
    }),
    api.delete("/api/agents/definitions/{slug}", ({ params, response }) => {
      rows = rows.filter((row) => row.slug !== params.slug);
      return response(200).json({ deleted: true });
    }),
  );
  renderConsole();
  await screen.findByText("Copilot");
  expect(screen.queryByRole("button", { name: /row actions/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create agent" }));
  const sheet = within(await screen.findByRole("dialog"));
  fireEvent.change(sheet.getByLabelText(/Slug/), { target: { value: "ops" } });
  fireEvent.change(sheet.getByLabelText(/Agent name/), { target: { value: "Operations" } });
  fireEvent.click(sheet.getByRole("combobox", { name: en.agent.definitions.model }));
  fireEvent.click(await screen.findByRole("option", { name: "Assistant" }));
  fireEvent.click(sheet.getByRole("combobox", { name: en.agent.models.debug.effort }));
  fireEvent.click(await screen.findByRole("option", { name: "High" }));
  for (const name of ["listRoles", "Checklist", "Gateway", "Analyst", "Manual", "Policies"])
    fireEvent.click(sheet.getByRole("checkbox", { name }));
  fireEvent.click(sheet.getByRole("button", { name: common.save }));
  await screen.findByText("Operations");
  expect(rows[1]).toMatchObject({
    slug: "ops",
    modelConfig: { modelId: "model-a", api: "responses", reasoningEffort: "high" },
    tools: ["listRoles"],
    skillIds: [2],
    mcpServerIds: [3],
    knowledgeBaseIds: [5, 6],
    allowedRoleIds: [4],
  });
  const row = screen.getByText("Operations").closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: common.edit }));
  const edit = within(await screen.findByRole("dialog"));
  expect((edit.getByLabelText(/Slug/) as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(edit.getByRole("radio", { name: en.agent.skills.statusDisabled }));
  fireEvent.click(edit.getByRole("button", { name: common.save }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await screen.findByText(en.agent.skills.statusDisabled);
  fireEvent.click(screen.getByRole("button", { name: /row actions/i }));
  fireEvent.click(await screen.findByRole("menuitem", { name: common.delete }));
  const confirmation = await screen.findByRole("alertdialog");
  expect(rows).toHaveLength(2);
  fireEvent.click(within(confirmation).getByRole("button", { name: common.deleteConfirm }));
  await waitFor(() => expect(screen.queryByText("Operations")).toBeNull());
  expect(rows).toEqual([builtin]);
});

it("keeps a list-only operator in read-only mode", async () => {
  server.use(
    api.get("/api/agents/definitions/options", ({ response }) =>
      response(200).json({
        tools: [],
        roles: [],
        skills: [],
        knowledgeBases: [
          { id: 5, name: "Manual" },
          { id: 6, name: "Policies" },
        ],
        mcpServers: [],
        models: [],
        reasoningEfforts: {},
        departmentAuditSkill: false,
      }),
    ),
    api.get("/api/agents/definitions", ({ response }) => response(200).json([builtin])),
  );
  renderConsole({ authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_DEFINITION_LIST] }) });
  await screen.findByText("Copilot");
  expect(screen.queryByRole("button", { name: "Create agent" })).toBeNull();
  expect(screen.queryByRole("button", { name: common.edit })).toBeNull();
});
