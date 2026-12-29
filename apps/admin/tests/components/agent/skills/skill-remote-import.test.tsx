// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AgentSkillsConsole } from "@/components/agent/skills/skills-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

const labels = en.agent.skills;
function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["skill_operator"],
    permissions: [
      PERMISSIONS.AGENT_SKILL_LIST,
      PERMISSIONS.AGENT_SKILL_CREATE,
      PERMISSIONS.AGENT_SKILL_UPDATE,
      PERMISSIONS.AGENT_SKILL_DELETE,
      PERMISSIONS.SYSTEM_USER_LIST,
      PERMISSIONS.SYSTEM_USER_EXPORT,
    ],
    dataScopes: [],
    ...overrides,
  };
}

let unbind: () => void;
beforeEach(() => {
  server.use(
    api.get("/api/agents/skills/runtime", ({ response }) =>
      response(200).json({ sandboxEnabled: false }),
    ),
  );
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
          <AgentSkillsConsole impersonated={impersonated} />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

type Skill = ApiComponents["schemas"]["AgentSkill"];
const installed: Skill = {
  id: 1,
  slug: "weekly",
  name: "Weekly review",
  description: "Check reports",
  version: "1.2",
  sourceKind: "github",
  sourceRef: "https://github.com/org/repo/tree/main/weekly",
  license: null,
  compatibility: null,
  hasScripts: true,
  fileCount: 3,
  bundleSha256: "a".repeat(64),
  isBuiltin: false,
  boundAgents: [],
  requiredPermissions: [],
  status: "disabled",
  createdAt: "2026-12-18T08:30:00.000Z",
  updatedAt: "2026-12-18T08:30:00.000Z",
};

function catalog(items: Skill[]) {
  server.use(
    api.get("/api/agents/skills", ({ response }) => response(200).json(items)),
    api.get("/api/agents/skills/options", ({ response }) =>
      response(200).json({ permissions: [] }),
    ),
  );
}

it("keeps input and upload exclusive, confirms a duplicate and advances to configuration", async () => {
  const requests: unknown[] = [];
  const first = Promise.withResolvers<void>();
  catalog([]);
  server.use(
    api.post("/api/agents/skills/import-source", async ({ request, response }) => {
      requests.push(await request.json());
      if (requests.length === 1) {
        await first.promise;
        return response(409).json({
          code: "CONFLICT",
          message: "Already installed",
          messageKey: "errors.conflict",
        });
      }
      return response(200).json({
        ...installed,
        status: "active",
        boundAgents: [{ slug: "copilot", name: "Copilot", published: true, draft: false }],
      });
    }),
  );
  renderConsole();
  fireEvent.click(await screen.findByRole("button", { name: labels.addCard }));
  const input = await screen.findByRole("textbox", { name: "Source URL or registry ID" });
  expect(screen.getByText("Import").getAttribute("aria-current")).toBe("step");
  const zone = screen.getByRole("button", { name: labels.choose });
  fireEvent.change(input, { target: { value: " " + installed.sourceRef + " " } });
  expect(zone.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Import from source" }));
  expect(await screen.findByText("Fetching skill…")).toBeDefined();
  first.resolve();
  const confirmation = within(await screen.findByRole("alertdialog"));
  expect(requests).toEqual([{ source: installed.sourceRef }]);
  fireEvent.click(confirmation.getByRole("button", { name: labels.replace }));
  await screen.findByText("Configure", { selector: '[aria-current="step"]' });
  expect(screen.queryByRole("checkbox", { name: "Copilot" })).toBeNull();
  expect(screen.getByText("Configure").getAttribute("aria-current")).toBe("step");
  expect(requests[1]).toEqual({ source: installed.sourceRef, overwrite: true });
  expect(screen.getByText("GitHub")).toBeDefined();
});
it("syncs from the card and settings without discarding unsaved governance", async () => {
  let current = installed;
  catalog([current]);
  server.use(
    api.get("/api/agents/skills", ({ response }) => response(200).json([current])),
    api.post("/api/agents/skills/{slug}/sync", ({ params, response }) => {
      if (params.slug !== "weekly")
        return response(404).json({ code: "NOT_FOUND", message: "Unknown skill" });
      current = { ...current, version: current.version === "1.2" ? "2.0" : "3.0" };
      return response(200).json(current);
    }),
  );
  renderConsole();
  const card = within(await screen.findByRole("article"));
  fireEvent.click(card.getByRole("button", { name: "Actions for Weekly review (weekly)" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sync from source" }));
  expect(await card.findByText("2.0")).toBeDefined();
  fireEvent.click(card.getByRole("button", { name: "Edit Weekly review (weekly)" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(installed.sourceRef!)).toBeDefined();

  fireEvent.click(dialog.getByRole("button", { name: "Sync from source" }));
  expect(await card.findByText("3.0")).toBeDefined();
  expect(dialog.queryByRole("checkbox", { name: "Copilot" })).toBeNull();
});
it("shows upload progress and reports a conflict without offering overwrite to creators", async () => {
  const pending = Promise.withResolvers<void>();
  catalog([installed]);
  server.use(
    api.post("/api/agents/skills/import-file", async ({ response }) => {
      await pending.promise;
      return response(409).json({
        code: "CONFLICT",
        message: "Already installed",
        messageKey: "errors.conflict",
      });
    }),
  );
  renderConsole({
    authz: makeAuthz({
      permissions: [PERMISSIONS.AGENT_SKILL_LIST, PERMISSIONS.AGENT_SKILL_CREATE],
    }),
  });
  const card = within(await screen.findByRole("article"));
  expect(card.getByRole("button", { name: "View files Weekly review (weekly)" })).toBeDefined();
  expect(card.queryByRole("button", { name: /^Edit(?: |$)/ })).toBeNull();
  expect(card.queryByRole("switch")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: labels.addCard }));
  const zone = await screen.findByRole("button", { name: labels.choose });
  fireEvent.dragOver(zone);
  fireEvent.drop(zone, { dataTransfer: { files: [new File(["example"], "SKILL.md")] } });
  expect(await screen.findByText(labels.uploading)).toBeDefined();
  expect(screen.getByRole("textbox", { name: labels.sourceLabel }).hasAttribute("disabled")).toBe(
    true,
  );
  pending.resolve();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Already installed"));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});
