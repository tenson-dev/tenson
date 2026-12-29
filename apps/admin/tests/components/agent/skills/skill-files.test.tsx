// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentSkillsConsole } from "@/components/agent/skills/skills-console";
import en from "@/i18n/messages/en-US";
import { INVALIDATE_SCOPES, invalidateQueryScope } from "@/lib/api/query-keys";
import { AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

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

type Skill = ApiComponents["schemas"]["AgentSkill"];
const installed: Skill = {
  id: 1,
  slug: "weekly",
  name: "Weekly review",
  description: "Check reports",
  version: "1.2",
  sourceKind: "upload",
  sourceRef: null,
  license: null,
  compatibility: null,
  hasScripts: true,
  fileCount: 5,
  bundleSha256: "a".repeat(64),
  isBuiltin: false,
  boundAgents: [],
  requiredPermissions: [],
  status: "disabled",
  createdAt: "2026-12-18T08:30:00.000Z",
  updatedAt: "2026-12-18T08:30:00.000Z",
};
const builtin: Skill = {
  ...installed,
  id: null,
  slug: "dept-audit-export",
  name: "dept-audit-export",
  isBuiltin: true,
  sourceKind: "builtin",
  hasScripts: false,
  fileCount: 1,
  status: "active",
  boundAgents: [{ slug: "copilot", name: "Copilot", published: true, draft: false }],
  version: null,
  createdAt: null,
  updatedAt: null,
};

const files = [
  { path: "SKILL.md", kind: "skill", content: "Read the reports" },
  { path: "references/guide.md", kind: "reference", content: "Reference guide" },
  { path: "scripts/run.py", kind: "script", content: "print(42)" },
  { path: "assets/logo.bin", kind: "asset", content: null },
  { path: "LICENSE", kind: "other", content: "MIT" },
] as const;
function renderConsole(runtime = { sandboxEnabled: false }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  server.use(
    api.get("/api/agents/skills/runtime", ({ response }) => response(200).json(runtime)),
    api.get("/api/agents/skills", ({ response }) => response(200).json([builtin, installed])),
    api.get("/api/agents/skills/{slug}/files", ({ params, response }) =>
      response(200).json({
        files: (params.slug === builtin.slug ? files.slice(0, 1) : files).map(
          ({ path, kind, content }) => ({
            path,
            kind,
            isText: content !== null,
            sizeBytes: content?.length ?? 42,
            sha256: "a".repeat(64),
          }),
        ),
      }),
    ),
    api.get("/api/agents/skills/{slug}/files/content", ({ params, request, response }) => {
      const path = new URL(request.url).searchParams.get("path");
      const file = files.find((f) => f.path === path)!;
      const content = params.slug === builtin.slug ? "Audit instructions" : file.content;
      return response(200).json({
        ...file,
        content,
        isText: content !== null,
        sizeBytes: content?.length ?? 42,
      });
    }),
  );
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider
          initialAuthz={{
            userId: "reader",
            deptId: 1,
            deptPath: "1",
            deptName: "HQ",
            isSuperAdmin: false,
            roleCodes: [],
            permissions: [PERMISSIONS.AGENT_SKILL_LIST],
            dataScopes: [],
          }}
        >
          <AgentSkillsConsole />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return client;
}

async function openFiles(item: Skill) {
  const card = within(await screen.findByRole("article", { name: item.name }));
  fireEvent.click(card.getByRole("button", { name: `View files ${item.name} (${item.slug})` }));
  return within(await screen.findByRole("dialog"));
}

it("opens SKILL.md and switches between grouped references, archived scripts, binary assets and other files", async () => {
  renderConsole();
  const sheet = await openFiles(installed);
  expect(await sheet.findByText("Read the reports")).toBeDefined();
  expect(sheet.getAllByRole("heading", { level: 3 }).map((el) => el.textContent)).toEqual([
    "references/",
    "scripts/",
    "assets/",
    "Other",
  ]);
  fireEvent.click(sheet.getByRole("button", { name: "references/guide.md" }));
  expect(await sheet.findByText("Reference guide")).toBeDefined();
  fireEvent.click(sheet.getByRole("button", { name: "scripts/run.py" }));
  expect(await sheet.findByText("print(42)")).toBeDefined();
  expect(sheet.getByText("Pending sandbox · Scripts archived")).toBeDefined();
  fireEvent.click(sheet.getByRole("button", { name: "assets/logo.bin" }));
  expect(await sheet.findByText(/Binary file cannot be previewed.*42/)).toBeDefined();
  expect(sheet.queryByText("Pending sandbox · Scripts archived")).toBeNull();
  fireEvent.click(sheet.getByRole("button", { name: "LICENSE" }));
  expect(await sheet.findByText("MIT")).toBeDefined();
});

it("lets a reader preview the built-in Skill and download either Skill from the sheet or card menu", async () => {
  const downloads: string[] = [];
  const requests: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:skill");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  server.use(
    api.untyped.get(location.origin + "/api/agents/skills/:slug/export", ({ request }) => {
      requests.push(new URL(request.url).pathname);
      return new Response("PK", { headers: { "Content-Type": "application/zip" } });
    }),
  );
  renderConsole();
  for (const item of [installed, builtin]) {
    const card = within(await screen.findByRole("article", { name: item.name }));
    fireEvent.click(card.getByRole("button", { name: `Actions for ${item.name} (${item.slug})` }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    fireEvent.click(menu.getByRole("menuitem", { name: "Export .zip" }));
    await waitFor(() => expect(downloads).toContain(item.slug + ".zip"));
  }
  const sheet = await openFiles(builtin);
  expect(await sheet.findByText("Audit instructions")).toBeDefined();
  expect(sheet.getByText("Built-in · Read only")).toBeDefined();
  fireEvent.click(sheet.getByRole("button", { name: "Export .zip" }));
  await waitFor(() =>
    expect(downloads).toEqual(["weekly.zip", "dept-audit-export.zip", "dept-audit-export.zip"]),
  );
  expect(requests).toEqual([
    "/api/agents/skills/weekly/export",
    "/api/agents/skills/dept-audit-export/export",
    "/api/agents/skills/dept-audit-export/export",
  ]);
});

it("refreshes a reader's Skill card and open script preview when sandbox settings change", async () => {
  const runtime = { sandboxEnabled: true };
  const client = renderConsole(runtime);
  const card = within(await screen.findByRole("article", { name: installed.name }));
  const ready = "Sandbox ready · Scripts executable";
  const pending = "Pending sandbox · Scripts archived";
  expect(await card.findByText(ready)).toBeDefined();
  const sheet = await openFiles(installed);
  fireEvent.click(await sheet.findByRole("button", { name: "scripts/run.py" }));
  expect(await sheet.findByText(ready)).toBeDefined();
  runtime.sandboxEnabled = false;
  await act(async () => {
    await invalidateQueryScope(client, INVALIDATE_SCOPES.agentSandbox);
  });
  expect(await sheet.findByText(pending)).toBeDefined();
  expect(card.getByText(pending)).toBeDefined();
});
