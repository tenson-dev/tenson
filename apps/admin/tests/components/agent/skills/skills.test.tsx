// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PermissionCatalogItem } from "@/components/agent/shared/permission-selector";
import { AgentSkillsConsole } from "@/components/agent/skills/skills-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

const labels = en.agent.skills;
const commonLabels = en.system.common;

const PERMISSION_CATALOG_FIXTURE: PermissionCatalogItem[] = [
  {
    id: 1,
    parentId: null,
    code: PERMISSIONS.SYSTEM,
    name: "System administration",
    type: "DIR",
    routeKey: "/system",
    icon: "settings",
    sortOrder: 10,
  },
  {
    id: 2,
    parentId: 1,
    code: PERMISSIONS.SYSTEM_USER_LIST,
    name: "Users",
    type: "MENU",
    routeKey: "/system/users",
    icon: "users",
    sortOrder: 10,
  },
  {
    id: 3,
    parentId: 2,
    code: PERMISSIONS.SYSTEM_USER_DELETE,
    name: "Delete user",
    type: "ACTION",
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    id: 4,
    parentId: 2,
    code: PERMISSIONS.SYSTEM_USER_EXPORT,
    name: "Export users",
    type: "ACTION",
    routeKey: null,
    icon: null,
    sortOrder: 40,
  },
];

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
  sourceKind: "upload",
  sourceRef: null,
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
const options = api.get("/api/agents/skills/options", ({ response }) =>
  response(200).json({
    permissions: PERMISSION_CATALOG_FIXTURE,
  }),
);

describe("Agent Skills Management Console (/agent/skills)", () => {
  it("filters cards and toggles only the installed skill status", async () => {
    let item = installed;
    let patch: unknown;
    server.use(
      options,
      api.get("/api/agents/skills", ({ response }) => response(200).json([builtin, item])),
      api.patch("/api/agents/skills/{slug}", async ({ request, response }) => {
        patch = await request.json();
        item = { ...item, status: "active" };
        return response(200).json(item);
      }),
    );
    renderConsole();
    const readOnly = within(await screen.findByRole("article", { name: builtin.name }));
    expect(readOnly.getByText("Built-in · Read only")).toBeDefined();
    expect(readOnly.queryByRole("switch")).toBeNull();
    expect(readOnly.queryByRole("button", { name: /^Edit(?: |$)/ })).toBeNull();
    const card = within(screen.getByRole("article", { name: item.name }));
    expect(card.getByText("1.2")).toBeDefined();
    expect(await card.findByText(labels.archivedScripts)).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: /Disabled/ }));
    expect(screen.queryByText(builtin.name)).toBeNull();
    const search = screen.getByRole("searchbox", { name: labels.searchAria });
    fireEvent.change(search, { target: { value: "unrelated" } });
    expect(screen.queryByText(item.name)).toBeNull();
    fireEvent.change(search, { target: { value: "check reports" } });
    fireEvent.click(screen.getByRole("switch", { name: "Enable Weekly review (weekly)" }));
    await waitFor(() => expect(patch).toEqual({ status: "active" }));
    await waitFor(() => expect(screen.queryByText(item.name)).toBeNull());
  });

  it("keeps bindings read-only, enables a skill and grants only held Permissions from collapsed settings", async () => {
    let payload: unknown;
    server.use(
      options,
      api.get("/api/agents/skills", ({ response }) => response(200).json([installed])),
      api.patch("/api/agents/skills/{slug}", async ({ request, response }) => {
        payload = await request.json();
        return response(200).json({
          ...installed,
          status: "active",
          requiredPermissions: [PERMISSIONS.SYSTEM_USER_EXPORT],
        });
      }),
    );
    renderConsole();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Weekly review (weekly)" }));
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.queryByRole("checkbox", { name: "Copilot" })).toBeNull();

    fireEvent.click(sheet.getByRole("switch"));
    expect(sheet.queryByRole("searchbox")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: /Required Permissions/ }));
    expect(
      (await sheet.findByRole("checkbox", { name: /system:user:delete/i })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
    fireEvent.click(sheet.getByRole("checkbox", { name: /system:user:export/i }));
    fireEvent.click(sheet.getByRole("button", { name: commonLabels.save }));
    await waitFor(() =>
      expect(payload).toEqual({
        status: "active",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_EXPORT],
      }),
    );
  });

  it("drops a bundle, previews the installed files and keeps it disabled on close", async () => {
    let items: Skill[] = [];
    let uploaded: FormData | undefined;
    server.use(
      options,
      api.get("/api/agents/skills", ({ response }) => response(200).json(items)),
      api.post("/api/agents/skills/import-file", async ({ request, response }) => {
        uploaded = await request.formData();
        items = [installed];
        return response(201).json(installed);
      }),
    );
    renderConsole();
    fireEvent.click(await screen.findByRole("button", { name: "Import a skill bundle" }));
    const zone = await screen.findByRole("button", { name: "Choose a file" });
    fireEvent.drop(zone, {
      dataTransfer: { files: [new File(["guide"], "review.zip", { type: "application/zip" })] },
    });
    expect(await screen.findByText("3 files")).toBeDefined();
    expect(uploaded?.get("file")).toMatchObject({ name: "review.zip" });
    expect(uploaded?.has("overwrite")).toBe(false);
    const preview = within(screen.getByRole("dialog"));
    expect(await preview.findByText(labels.archivedScripts)).toBeDefined();
    expect(preview.queryByRole("checkbox", { name: "Finance" })).toBeNull();
    fireEvent.click(preview.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(screen.getByRole("article")).getByRole("switch").getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("asks for confirmation before replacing an active skill from a file picker", async () => {
    const forms: FormData[] = [];
    const active: Skill = {
      ...installed,
      status: "active",
      boundAgents: [{ slug: "finance", name: "Finance", published: false, draft: true }],
    };
    server.use(
      options,
      api.get("/api/agents/skills", ({ response }) => response(200).json([active])),
      api.post("/api/agents/skills/import-file", async ({ request, response }) => {
        forms.push(await request.formData());
        if (forms.length === 1)
          return response(409).json({
            code: "CONFLICT",
            message: "Already installed",
            messageKey: "errors.conflict",
          });
        return response(200).json(active);
      }),
    );
    renderConsole();
    fireEvent.click(screen.getByRole("button", { name: labels.create }));
    fireEvent.change(screen.getByLabelText("Choose a file", { selector: "input" }), {
      target: { files: [new File(["review"], "SKILL.md")] },
    });
    const confirmation = within(await screen.findByRole("alertdialog"));
    expect(forms).toHaveLength(1);
    fireEvent.click(confirmation.getByRole("button", { name: "Replace skill" }));
    await waitFor(() => expect(forms).toHaveLength(2));
    await within(screen.getByRole("dialog")).findByRole("switch");
    expect(screen.getByText("Finance")).toBeDefined();
    expect(forms[1]?.get("overwrite")).toBe("true");
    expect(screen.queryByRole("checkbox", { name: "Finance" })).toBeNull();
    expect(
      within(screen.getByRole("dialog")).getByRole("switch").getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("hides mutations from readers and blocks the catalog during Impersonation", async () => {
    server.use(api.get("/api/agents/skills", ({ response }) => response(200).json([installed])));
    renderConsole({ authz: makeAuthz({ permissions: [PERMISSIONS.AGENT_SKILL_LIST] }) });
    const card = within(await screen.findByRole("article"));
    expect(card.queryByRole("button", { name: /^Edit(?: |$)/ })).toBeNull();
    expect(card.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: labels.create })).toBeNull();
    cleanup();
    renderConsole({ impersonated: true });
    expect(screen.getByText(labels.impersonationBlockedTitle)).toBeDefined();
    expect(screen.queryByRole("article")).toBeNull();
  });

  it("removes an installed skill only after confirmation", async () => {
    let items = [installed];
    server.use(
      options,
      api.get("/api/agents/skills", ({ response }) => response(200).json(items)),
      api.delete("/api/agents/skills/{slug}", ({ params, response }) => {
        items = items.filter((item) => item.slug !== params.slug);
        return response(200).json({ deleted: true });
      }),
    );
    renderConsole();
    fireEvent.click(
      await screen.findByRole("button", { name: "Actions for Weekly review (weekly)" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: commonLabels.delete }));
    const confirmation = within(await screen.findByRole("alertdialog"));
    expect(items).toHaveLength(1);
    fireEvent.click(confirmation.getByRole("button", { name: commonLabels.deleteConfirm }));
    await waitFor(() => expect(screen.queryByText(installed.name)).toBeNull());
    expect(items).toHaveLength(0);
  });
});
