// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { KnowledgeConsole } from "@/components/agent/knowledge/knowledge-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { agent, confirmAgentAction, performAgentAction } from "../../../support/agent-confirmation";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, presignedUpload } = await vi.hoisted(
  () => import("../../../support/api-server"),
);

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["agent_operator"],
    permissions: [
      PERMISSIONS.AGENT_KNOWLEDGE_LIST,
      PERMISSIONS.AGENT_KNOWLEDGE_CREATE,
      PERMISSIONS.AGENT_KNOWLEDGE_UPDATE,
      PERMISSIONS.AGENT_KNOWLEDGE_DELETE,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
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
  function Page() {
    const [recordNo, setRecordNo] = useState<string>();
    return (
      <KnowledgeConsole impersonated={impersonated} recordNo={recordNo} onOpen={setRecordNo} />
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider initialAuthz={authz}>
          <RouterProvider
            router={createRouter({
              routeTree: createRootRoute({ component: Page }),
              history: createMemoryHistory(),
            })}
          />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

const base: ApiComponents["schemas"]["KnowledgeBase"] = {
  id: 5,
  name: "Manual",
  description: "",
  deptId: 1,
  allowedRoleIds: [],
  status: "ready",
  documentCount: 0,
  chunkCount: 0,
  boundAgents: [],
};
const t = en.agent.knowledge;
const openCardLabel = (name: string, id: number) =>
  t.openDocuments.replace("{name}", `${name} (#${id})`);
const options = {
  departments: [{ id: 1, name: "HQ" }],
  roles: [{ id: 2, name: "Ops" }],
  knowledgeReady: true,
  embeddingModelName: "Text V1",
  rerankModelName: "Rank",
  defaults: { retrievalTopK: 8, minScore: 0.23 },
} satisfies ApiComponents["schemas"]["KnowledgeOptions"];
const unconfigured = {
  ...options,
  knowledgeReady: false,
  embeddingModelName: null,
  rerankModelName: null,
};
const path = "/api/agents/knowledge";
const docs = "/api/agents/knowledge/{id}/documents";
beforeEach(() =>
  server.use(
    api.get(path, ({ response }) => response(200).json([base])),
    api.get("/api/agents/knowledge/options", ({ response }) => response(200).json(options)),
  ),
);
it("creates a Knowledge Base with only name, description, Department and Roles", async () => {
  let submitted: unknown;
  server.use(
    api.post(path, async ({ request, response }) => {
      submitted = await request.json();
      return response(201).json({ id: 8 });
    }),
  );
  renderConsole();
  const card = await screen.findByRole("article", { name: base.name });
  expect(screen.queryByRole("table")).toBeNull();
  expect(within(card).getByText("HQ")).toBeDefined();
  expect(within(card).getByText(t.ready)).toBeDefined();
  expect(within(card).queryByRole("switch")).toBeNull();
  expect(within(card).getByText(en.agent.definitions.noDescription)).toBeDefined();
  expect(within(card).getByText(en.agent.definitions.all)).toBeDefined();
  expect(within(card).getByText(en.agent.skills.noAgents)).toBeDefined();
  expect(
    screen.queryByRole("columnheader", { name: en.agent.settings.scenes.embedding }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: t.create }));
  const form = within(await screen.findByRole("dialog"));
  expect(form.getAllByRole("combobox")).toHaveLength(1);
  expect(form.getAllByRole("textbox")).toHaveLength(2);
  expect(form.queryByRole("radio")).toBeNull();
  fireEvent.input(form.getByLabelText(en.agent.definitions.description), {
    target: { value: "Instructions" },
  });
  fireEvent.input(form.getByLabelText(/Knowledge base name/i), { target: { value: "Safety" } });
  fireEvent.click(form.getByRole("combobox", { name: /Department/ }));
  fireEvent.click(await screen.findByRole("option", { name: "HQ" }));
  fireEvent.click(form.getByRole("checkbox", { name: "Ops" }));
  fireEvent.click(form.getByRole("button", { name: en.system.common.save }));
  await waitFor(() =>
    expect(submitted).toEqual({
      name: "Safety",
      description: "Instructions",
      deptId: 1,
      allowedRoleIds: [2],
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("allows editing Knowledge Base metadata without a knowledge Model Assignment", async () => {
  let submitted: unknown;
  server.use(
    api.get("/api/agents/knowledge/options", ({ response }) => response(200).json(unconfigured)),
    api.put("/api/agents/knowledge/{id}", async ({ request, response }) => {
      submitted = await request.json();
      return response(200).json({ id: base.id });
    }),
  );
  renderConsole();
  await screen.findByText(t.notReady);
  expect(screen.queryByRole("link", { name: t.openScenes })).toBeNull();
  const card = await screen.findByRole("article", { name: base.name });
  fireEvent.click(within(card).getByRole("button", { name: "Edit Manual (#5)" }));
  const form = within(await screen.findByRole("dialog"));
  expect(screen.queryByRole("button", { name: t.back })).toBeNull();
  fireEvent.input(form.getByLabelText(/Knowledge base name/i), { target: { value: "Updated" } });
  fireEvent.click(form.getByRole("button", { name: en.system.common.save }));
  await waitFor(() =>
    expect(submitted).toEqual({
      name: "Updated",
      description: "",
      deptId: 1,
      allowedRoleIds: [],
    }),
  );
  expect(screen.queryByRole("button", { name: t.back })).toBeNull();
});

it("deletes a Knowledge Base from card actions without opening its documents view", async () => {
  let bases = [
    base,
    {
      id: 6,
      name: "HR Policies",
      description: "Leave and onboarding rules",
      deptId: 1,
      allowedRoleIds: [2],
      status: "needs_reindex" as const,
      documentCount: 2,
      chunkCount: 14,
      boundAgents: [],
    },
  ];
  let deletedId: number | null = null;
  server.use(
    api.get(path, ({ response }) => response(200).json(bases)),
    api.delete("/api/agents/knowledge/{id}", ({ params, response }) => {
      deletedId = Number(params.id);
      bases = bases.filter((item) => item.id !== deletedId);
      return response(200).json({ deleted: true });
    }),
  );
  renderConsole();
  const hrCard = await screen.findByRole("article", { name: "HR Policies" });
  expect(within(hrCard).getByText("Leave and onboarding rules")).toBeDefined();
  expect(within(hrCard).getByText("Ops")).toBeDefined();
  expect(within(hrCard).getByText(t.needs_reindex)).toBeDefined();
  fireEvent.click(within(hrCard).getByRole("button", { name: "Actions for HR Policies (#6)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: en.system.common.delete }));
  expect(screen.queryByRole("button", { name: t.back })).toBeNull();
  const dialog = within(await screen.findByRole("alertdialog"));
  fireEvent.click(dialog.getByRole("button", { name: en.system.common.deleteConfirm }));
  await waitFor(() => expect(deletedId).toBe(6));
  await waitFor(() => expect(screen.queryByRole("article", { name: "HR Policies" })).toBeNull());
  expect(screen.queryByRole("button", { name: t.back })).toBeNull();
});

it("renders bound Agent Definitions with published, draft, and empty states on Knowledge Base cards", async () => {
  server.use(
    api.get(path, ({ response }) =>
      response(200).json([
        {
          ...base,
          id: 11,
          name: "Support Playbook",
          allowedRoleIds: [2],
          boundAgents: [
            { slug: "support-bot", name: "Support Bot", published: true, draft: false },
            { slug: "draft-helper", name: "Draft Helper", published: false, draft: true },
            { slug: "ops-copilot", name: "Ops Copilot", published: true, draft: true },
          ],
        },
        {
          ...base,
          id: 12,
          name: "Archive Notes",
          allowedRoleIds: [],
          boundAgents: [],
        },
      ]),
    ),
    api.get(docs, ({ response }) => response(200).json([])),
  );
  renderConsole();
  const boundCard = await screen.findByRole("article", { name: "Support Playbook" });
  expect(within(boundCard).getAllByText("Ops")).toHaveLength(1);
  expect(within(boundCard).getByText("Support Bot")).toBeDefined();
  expect(within(boundCard).getByText(en.agent.definitions.published)).toBeDefined();
  expect(within(boundCard).getByText("Draft Helper")).toBeDefined();
  expect(within(boundCard).getByText(en.agent.definitions.draft)).toBeDefined();
  expect(within(boundCard).getByText("Ops Copilot")).toBeDefined();
  expect(
    within(boundCard).getByText(
      `${en.agent.definitions.published} · ${en.agent.definitions.draft}`,
    ),
  ).toBeDefined();
  expect(within(boundCard).queryByText(en.agent.skills.noAgents)).toBeNull();

  const emptyCard = screen.getByRole("article", { name: "Archive Notes" });
  expect(within(emptyCard).getAllByText(en.agent.definitions.all)).toHaveLength(1);
  expect(within(emptyCard).getByText(en.agent.skills.noAgents)).toBeDefined();

  fireEvent.click(
    within(boundCard).getByRole("button", { name: openCardLabel("Support Playbook", 11) }),
  );
  expect(await screen.findByText(t.emptyDocumentsTitle)).toBeDefined();
});

it("filters Knowledge Base cards by status tabs and searches across name, description, and department", async () => {
  server.use(
    api.get(path, ({ response }) =>
      response(200).json([
        {
          id: 1,
          name: "Product Manual",
          description: "Onboarding guide",
          deptId: 1,
          allowedRoleIds: [],
          status: "ready",
          documentCount: 4,
          chunkCount: 32,
          boundAgents: [],
        },
        {
          id: 2,
          name: "Compliance Handbook",
          description: "Quarterly audit checklist",
          deptId: 2,
          allowedRoleIds: [2, 3],
          status: "needs_reindex",
          documentCount: 1,
          chunkCount: 0,
          boundAgents: [],
        },
        {
          id: 3,
          name: "Ops Runbook",
          description: "Incident playbooks",
          deptId: 1,
          allowedRoleIds: [2],
          status: "ready",
          documentCount: 0,
          chunkCount: 0,
          boundAgents: [],
        },
      ]),
    ),
    api.get("/api/agents/knowledge/options", ({ response }) =>
      response(200).json({
        ...options,
        departments: [
          { id: 1, name: "HQ" },
          { id: 2, name: "Legal" },
        ],
        roles: [
          { id: 2, name: "Ops" },
          { id: 3, name: "Audit" },
        ],
      }),
    ),
  );
  renderConsole();
  await screen.findByRole("article", { name: "Product Manual" });

  const statusTabs = within(screen.getByRole("tablist", { name: en.system.common.status }));
  const allTab = statusTabs.getByRole("tab", {
    name: new RegExp(`${en.agent.definitions.filterAll}.*3`),
  });
  const readyTab = statusTabs.getByRole("tab", { name: new RegExp(`${t.ready}.*2`) });
  const staleTab = statusTabs.getByRole("tab", { name: new RegExp(`${t.needs_reindex}.*1`) });

  fireEvent.click(readyTab);
  expect(screen.getByRole("article", { name: "Product Manual" })).toBeDefined();
  expect(screen.getByRole("article", { name: "Ops Runbook" })).toBeDefined();
  expect(screen.queryByRole("article", { name: "Compliance Handbook" })).toBeNull();

  fireEvent.click(staleTab);
  const complianceCard = screen.getByRole("article", { name: "Compliance Handbook" });
  expect(within(complianceCard).getByText("Legal")).toBeDefined();
  expect(
    within(complianceCard).getByText(en.agent.definitions.roleCount.replace("{count}", "2")),
  ).toBeDefined();
  expect(screen.queryByRole("article", { name: "Product Manual" })).toBeNull();

  fireEvent.click(allTab);
  expect(screen.getAllByRole("article")).toHaveLength(3);

  const searchInput = screen.getByRole("searchbox", { name: t.search });
  fireEvent.change(searchInput, { target: { value: "runbook" } });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByRole("article", { name: "Ops Runbook" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: en.agent.definitions.clearSearch }));
  expect(screen.getAllByRole("article")).toHaveLength(3);

  fireEvent.change(searchInput, { target: { value: "audit checklist" } });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByRole("article", { name: "Compliance Handbook" })).toBeDefined();

  fireEvent.change(searchInput, { target: { value: "legal" } });
  expect(screen.getAllByRole("article")).toHaveLength(1);
  expect(screen.getByRole("article", { name: "Compliance Handbook" })).toBeDefined();

  fireEvent.change(searchInput, { target: { value: "nonexistent" } });
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  expect(screen.getByText(t.noResults)).toBeDefined();
  const clearButtons = screen.getAllByRole("button", { name: en.agent.definitions.clearSearch });
  fireEvent.click(clearButtons.at(-1)!);
  expect(screen.getAllByRole("article")).toHaveLength(3);

  fireEvent.click(staleTab);
  fireEvent.change(searchInput, { target: { value: "runbook" } });
  expect(screen.queryAllByRole("article")).toHaveLength(0);
  expect(screen.getByText(t.noResults)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: en.agent.definitions.resetFilters }));
  expect(screen.getAllByRole("article")).toHaveLength(3);
  expect(allTab.getAttribute("aria-selected")).toBe("true");
});

it("displays formatted document and chunk scale badges for empty, unchunked, and populated Knowledge Bases", async () => {
  server.use(
    api.get(path, ({ response }) =>
      response(200).json([
        {
          id: 10,
          name: "Empty Base",
          description: "No files uploaded yet",
          deptId: 1,
          allowedRoleIds: [],
          status: "ready",
          documentCount: 0,
          chunkCount: 0,
          boundAgents: [],
        },
        {
          id: 11,
          name: "Queued Base",
          description: "Awaiting indexing",
          deptId: 1,
          allowedRoleIds: [2],
          status: "ready",
          documentCount: 3,
          chunkCount: 0,
          boundAgents: [],
        },
        {
          id: 12,
          name: "Enterprise Archive",
          description: "Large indexed corpus",
          deptId: 1,
          allowedRoleIds: [],
          status: "ready",
          documentCount: 1200,
          chunkCount: 24500,
          boundAgents: [],
        },
      ]),
    ),
  );
  renderConsole();

  const emptyCard = await screen.findByRole("article", { name: "Empty Base" });
  expect(within(emptyCard).getByText(t.statEmptyDocuments)).toBeDefined();
  expect(within(emptyCard).queryByText(t.statNoChunks)).toBeNull();
  expect(within(emptyCard).queryByText(/Documents /)).toBeNull();
  expect(within(emptyCard).queryByText(/Chunks /)).toBeNull();

  const queuedCard = screen.getByRole("article", { name: "Queued Base" });
  expect(within(queuedCard).getByText("Documents 3")).toBeDefined();
  expect(within(queuedCard).getByText(t.statNoChunks)).toBeDefined();
  expect(within(queuedCard).queryByText(t.statEmptyDocuments)).toBeNull();

  const archiveCard = screen.getByRole("article", { name: "Enterprise Archive" });
  expect(within(archiveCard).getAllByText("Documents 1,200")).toHaveLength(1);
  expect(within(archiveCard).getAllByText("Chunks 24,500")).toHaveLength(1);
  expect(within(archiveCard).queryByText(t.statEmptyDocuments)).toBeNull();
  expect(within(archiveCard).queryByText(t.statNoChunks)).toBeNull();
});

it("gates the dashed create card on create permission and unfiltered state", async () => {
  renderConsole();
  const addCard = await screen.findByRole("button", { name: t.addCard });
  expect(screen.getByRole("button", { name: t.create })).toBeDefined();
  fireEvent.click(addCard);
  expect(await screen.findByRole("dialog")).toBeDefined();
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const statusTabs = within(screen.getByRole("tablist", { name: en.system.common.status }));
  fireEvent.click(statusTabs.getByRole("tab", { name: new RegExp(t.ready) }));
  expect(screen.queryByRole("button", { name: t.addCard })).toBeNull();

  fireEvent.click(
    statusTabs.getByRole("tab", { name: new RegExp(en.agent.definitions.filterAll) }),
  );
  expect(screen.getByRole("button", { name: t.addCard })).toBeDefined();

  fireEvent.change(screen.getByRole("searchbox", { name: t.search }), {
    target: { value: "manual" },
  });
  expect(screen.queryByRole("button", { name: t.addCard })).toBeNull();
});

it("marks the catalog busy while fetching, shows an empty state for read-only users, and blocks impersonation", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  server.use(
    api.get(path, async ({ response }) => {
      await promise;
      return response(200).json([]);
    }),
  );
  renderConsole({
    authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_KNOWLEDGE_LIST] }),
  });
  await screen.findByRole("heading", { name: t.title });
  const grid = screen.getByRole("tabpanel").querySelector("[aria-busy]");
  expect(grid?.getAttribute("aria-busy")).toBe("true");
  expect(screen.queryByText(t.empty)).toBeNull();
  expect(screen.queryByRole("button", { name: t.addCard })).toBeNull();

  resolve();
  expect(await screen.findByText(t.empty)).toBeDefined();
  expect(grid?.getAttribute("aria-busy")).toBe("false");
  expect(screen.queryByRole("button", { name: t.create })).toBeNull();
  expect(screen.queryByRole("button", { name: t.addCard })).toBeNull();

  cleanup();
  let listRequested = false;
  server.use(
    api.get(path, ({ response }) => {
      listRequested = true;
      return response(200).json([base]);
    }),
  );
  renderConsole({ impersonated: true });
  expect(await screen.findByText(en.agent.definitions.blocked)).toBeDefined();
  expect(listRequested).toBe(false);
});

it("links to model assignments with read permission and disables indexing and retrieval until ready", async () => {
  server.use(
    api.get("/api/agents/knowledge/options", ({ response }) => response(200).json(unconfigured)),
    api.get(docs, ({ response }) =>
      response(200).json([
        {
          id: 4,
          fileId: 3,
          name: "guide.pdf",
          status: "failed",
          error: "embedding",
          chunkCount: 0,
          embeddingFingerprint: null,
        },
      ]),
    ),
  );
  const authz = makeAuthz();
  renderConsole({
    authz: { ...authz, permissions: [...authz.permissions, PERMISSIONS.AGENT_SETTING_READ] },
  });
  const link = await screen.findByRole("link", { name: t.openScenes });
  expect(link.getAttribute("href")).toBe("/agent/settings?group=scenes");
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText(t.errors.embedding);
  expect(screen.getByRole("table")).toBeDefined();
  expect(screen.getByText(t.notReady)).toBeDefined();
  expect(screen.getByRole("link", { name: t.openScenes })).toBeDefined();
  for (const name of [t.importFiles, t.rebuild, `${t.retry} guide.pdf (#4)`]) {
    expect(
      screen
        .getByRole("button", { name })
        .matches(":disabled, [aria-disabled=true], [data-disabled]"),
    ).toBe(true);
  }
  const recall = screen.getByRole("tab", { name: t.recall });
  expect(recall.matches(":disabled, [aria-disabled=true], [data-disabled]")).toBe(true);
  expect(screen.getByRole("button", { name: t.settings })).toHaveProperty("disabled", false);
});

it("disables first import and the stale index rebuild when knowledge is unavailable", async () => {
  server.use(
    api.get(path, ({ response }) => response(200).json([{ ...base, status: "needs_reindex" }])),
    api.get("/api/agents/knowledge/options", ({ response }) => response(200).json(unconfigured)),
    api.get(docs, ({ response }) => response(200).json([])),
  );
  renderConsole();
  await screen.findByText(t.notReady);
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText(t.emptyDocumentsTitle);
  for (const name of [t.importFirst, t.rebuild]) {
    expect(screen.getByRole("button", { name })).toHaveProperty("disabled", true);
  }
});

it("explains OCR and Document Parser failures on the affected Knowledge Documents", async () => {
  const errors = ["ocr_required", "parser_unavailable"] as const;
  server.use(
    api.get(docs, ({ response }) =>
      response(200).json(
        errors.map((error, index) => ({
          id: index + 1,
          fileId: index + 1,
          name: `scan-${index}.pdf`,
          status: "failed" as const,
          error,
          chunkCount: 0,
          embeddingFingerprint: null,
        })),
      ),
    ),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  for (const [index, error] of errors.entries()) {
    const row = await screen.findByRole("row", { name: new RegExp(`scan-${index}`) });
    expect(within(row).getByText(t.errors[error])).toBeDefined();
  }
});

it("shows a failed document, retries it, pages through the chunks and confirms deletion", async () => {
  let rows: ApiComponents["schemas"]["KnowledgeDocument"][] = [
    {
      id: 4,
      name: "guide.pdf",
      fileId: 3,
      status: "failed",
      error: "embedding",
      chunkCount: 0,
      embeddingFingerprint: null,
    },
  ];
  server.use(
    api.get(docs, ({ response }) => response(200).json(rows)),
    api.post("/api/agents/knowledge/{id}/documents/{documentId}/retry", ({ response }) => {
      rows = [{ ...rows[0]!, status: "ready", error: null, chunkCount: 11 }];
      return response(202).json({ accepted: 1 });
    }),
    api.get("/api/agents/knowledge/{id}/documents/{documentId}/chunks", ({ request, response }) => {
      const next = new URL(request.url).searchParams.get("page") === "2";
      return response(200).json({
        total: 11,
        items: [
          {
            ordinal: next ? 11 : 1,
            headingPath: [],
            sectionId: next ? 42 : null,
            section: next
              ? {
                  ordinal: 2,
                  headingPath: [],
                  content: "Second page",
                  location: { unit: "page", start: 1, end: 1 },
                }
              : null,
            content: next ? "Second page" : "First page",
            location: { unit: "page", start: 1, end: 1 },
          },
        ],
      });
    }),
    api.delete("/api/agents/knowledge/{id}/documents/{documentId}", ({ response }) => {
      rows = [];
      return response(200).json({ deleted: true });
    }),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText(t.errors.embedding);
  fireEvent.click(screen.getByRole("button", { name: `${t.retry} guide.pdf (#4)` }));
  fireEvent.click(await screen.findByRole("button", { name: `${t.preview} guide.pdf (#4)` }));
  await screen.findByText("First page");
  expect(screen.queryByRole("button", { name: t.sectionContext })).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: t.next }));
  await screen.findByText("Second page");
  expect(screen.queryByRole("button", { name: t.sectionContext })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: t.close }));
  fireEvent.click(await screen.findByRole("button", { name: "Actions for guide.pdf (#4)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: en.system.common.delete }));
  const confirm = within(await screen.findByRole("alertdialog"));
  expect(rows).toHaveLength(1);
  fireEvent.click(confirm.getByRole("button", { name: en.system.common.deleteConfirm }));
  await waitFor(() => expect(screen.queryByText("guide.pdf")).toBeNull());
});
it("keeps a single page when a Knowledge Document has no published chunks", async () => {
  server.use(
    api.get(docs, ({ response }) =>
      response(200).json([
        {
          id: 4,
          name: "guide.pdf",
          fileId: 3,
          status: "ready",
          error: null,
          // The preview can observe a newer count than the document list.
          chunkCount: 11,
          embeddingFingerprint: null,
        },
      ]),
    ),
    api.get("/api/agents/knowledge/{id}/documents/{documentId}/chunks", ({ response }) =>
      response(200).json({ total: 0, items: [] }),
    ),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText("guide.pdf");
  const documentName = "Open chunks for guide.pdf (#4)";
  expect(
    agent
      .snapshot()
      .filter((entry) => !entry.offPage)
      .map((entry) => entry.label),
  ).toEqual(expect.arrayContaining([documentName, "Preview chunks guide.pdf (#4)"]));
  expect(screen.getByRole("button", { name: documentName }).textContent).toBe("guide.pdf");
  await performAgentAction({ ref: documentName, action: "press" });
  const preview = within(await screen.findByRole("dialog"));
  expect(await preview.findByText("1 / 1")).toBeDefined();
  for (const name of [t.prev, t.next])
    expect(preview.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
});

it("hides mutations from read-only users and flags stale indexes", async () => {
  server.use(
    api.get(path, ({ response }) => response(200).json([{ ...base, status: "needs_reindex" }])),
    api.get(docs, ({ response }) => response(200).json([])),
  );
  renderConsole({ authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_KNOWLEDGE_LIST] }) });
  const card = await screen.findByRole("article", { name: base.name });
  expect(within(card).getByText(t.needs_reindex)).toBeDefined();
  expect(screen.queryByRole("button", { name: t.create })).toBeNull();
  fireEvent.click(within(card).getByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText(t.emptyDocumentsTitle);
  expect(screen.getByText(t.rebuildBanner)).toBeDefined();
  expect(screen.queryByRole("button", { name: t.rebuild })).toBeNull();
  expect(screen.queryByRole("button", { name: t.importFiles })).toBeNull();
  expect(screen.queryByRole("button", { name: t.settings })).toBeNull();
});

it("imports confirmed Standalone Files and requests a rebuild only after confirmation", async () => {
  let source: unknown;
  let selection: unknown;
  const rebuilds: number[] = [];
  server.use(
    api.get(docs, ({ response }) => response(200).json([])),
    api.post("/api/files/presign-upload", async ({ request, response }) => {
      source = await request.json();
      return response(201).json(presignedUpload(42));
    }),
    api.untyped.put(
      "https://storage.example/:id",
      () => new Response(null, { headers: { "Access-Control-Allow-Origin": location.origin } }),
    ),
    api.post("/api/files/{id}/confirm", ({ response }) =>
      response(200).json({
        id: 42,
        originalName: "manual.md",
        sizeBytes: 4,
        mimeType: "text/markdown",
        status: "ready",
        bizType: "standalone",
        deptId: 1,
        createdBy: "user",
        expiresAt: null,
        createdAt: "2026-12-12T00:33:00.000Z",
      }),
    ),
    api.post(docs, async ({ request, response }) => {
      selection = await request.json();
      return response(202).json({ accepted: 1 });
    }),
    api.post("/api/agents/knowledge/{id}/rebuild", ({ params, response }) => {
      rebuilds.push(Number(params.id));
      return response(202).json({ accepted: 1 });
    }),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  fireEvent.click(screen.getByRole("button", { name: t.importFiles }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(dialog.querySelector("input[type=file]")!, {
    target: { files: [new File(["text"], "manual.md", { type: "text/markdown" })] },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: t.importFiles }));
  await waitFor(() => expect(selection).toEqual({ fileIds: [42] }));
  expect(source).toMatchObject({ bizType: "standalone", fileName: "manual.md" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: t.rebuild }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByRole("button", { name: "Confirm rebuild" })).toBeDefined();
  await confirmAgentAction("Confirm rebuild", base.name, () => expect(rebuilds).toEqual([]));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(rebuilds).toEqual([base.id]);
});

it("tests recall in the retrieval tab with scores, degraded state, and chunk jump", async () => {
  let submitted: unknown;
  server.use(
    api.get(docs, ({ response }) =>
      response(200).json([
        {
          id: 3,
          name: "guide.pdf",
          fileId: 9,
          status: "ready",
          error: null,
          chunkCount: 2,
          embeddingFingerprint: null,
        },
      ]),
    ),
    api.get("/api/agents/knowledge/{id}/documents/{documentId}/chunks", ({ response }) =>
      response(200).json({
        total: 2,
        items: [
          {
            ordinal: 2,
            sectionId: 42,
            headingPath: ["Benefits", "Time off"],
            section: {
              ordinal: 1,
              content: "Annual leave and vacation allowance details",
              headingPath: ["Benefits", "Time off"],
              location: { unit: "page", start: 3, end: 5 },
            },
            content: "Vacation allowance full text",
            location: { unit: "page", start: 4, end: 5 },
          },
        ],
      }),
    ),
    api.post("/api/agents/knowledge/{id}/search", async ({ request, response }) => {
      const body = await request.json();
      submitted = body;
      const degraded = body.query === "offline";
      return response(200).json({
        rerankStatus: degraded ? "degraded" : "applied",
        hits: [
          {
            knowledgeBaseId: 5,
            documentId: 3,
            ordinal: 2,
            sectionId: 42,
            headingPath: ["Benefits", "Time off"],
            documentName: "guide.pdf",
            location: { unit: "page", start: 4, end: 5 },
            content: "Vacation allowance",
            hybridScore: 0.0325,
            rerankScore: degraded ? null : 0.981,
          },
        ],
      });
    }),
  );
  renderConsole({ authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_KNOWLEDGE_LIST] }) });
  fireEvent.click(await screen.findByRole("button", { name: openCardLabel(base.name, base.id) }));
  await screen.findByText("Text V1");
  fireEvent.click(await screen.findByRole("tab", { name: t.recall }));
  const panel = within(await screen.findByRole("tabpanel"));
  expect(screen.getAllByText(/Text V1/)).toHaveLength(1);
  expect(screen.getAllByText(/Rerank \(Rank\)/)).toHaveLength(1);
  expect(panel.getByRole("textbox", { name: /Top-K/ })).toHaveProperty("value", "8");
  expect(panel.getByRole("textbox", { name: t.minScore })).toHaveProperty("value", "0.23");
  const query = panel.getByLabelText(/Question/);
  fireEvent.input(query, { target: { value: "Vacation" } });
  fireEvent.input(panel.getByRole("textbox", { name: /Top-K/ }), { target: { value: "3" } });
  fireEvent.input(panel.getByRole("textbox", { name: /Minimum similarity/ }), {
    target: { value: "0.6" },
  });
  fireEvent.click(panel.getByRole("button", { name: t.runSearch }));
  await panel.findByText("Vacation allowance");
  expect(submitted).toEqual({ query: "Vacation", topK: 3, minScore: 0.6 });
  expect(panel.getByText(/guide.pdf/)).toBeDefined();
  expect(panel.getByText(/Page 4–5/)).toBeDefined();
  expect(panel.getByText(/Benefits > Time off/)).toBeDefined();
  expect(panel.getByText(/0.0325/)).toBeDefined();
  expect(panel.getByText(/0.981/)).toBeDefined();
  fireEvent.click(panel.getByRole("button", { name: t.viewInDocument }));
  const preview = within(await screen.findByRole("dialog"));
  await preview.findByText("Vacation allowance full text");
  expect(preview.getByText(/Benefits > Time off/)).toBeDefined();
  const toggle = preview.getByRole("button", { name: t.sectionContext, expanded: false });
  const context = "Annual leave and vacation allowance details";
  expect(preview.queryByText(context)).toBeNull();
  fireEvent.click(toggle);
  expect(await preview.findByText(context)).toBeDefined();
  fireEvent.click(toggle);
  await waitFor(() => expect(preview.queryByText(context)).toBeNull());
  fireEvent.click(preview.getByRole("button", { name: t.close }));
  fireEvent.input(query, { target: { value: "offline" } });
  fireEvent.click(panel.getByRole("button", { name: t.runSearch }));
  await panel.findByText(/Rerank unavailable/);
  expect(panel.queryByText(/0.981/)).toBeNull();
});
