// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PERMISSIONS } from "@workspace/shared";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PermissionCatalogItem } from "@/components/agent/permission-selector";
import type { AgentSkillItem } from "@/components/agent/skill-form-dialog";
import { AgentSkillsConsole } from "@/components/agent/skills-console";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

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

describe("Agent Skills Management Console (/agent/skills)", () => {
  it("renders skills with slug, status badges, required permissions, and timezone-formatted timestamps", async () => {
    const skills: AgentSkillItem[] = [
      {
        id: 1,
        slug: "dept-weekly-review",
        name: "Weekly Department Review",
        description: "Audit active users across the department",
        contentMd: "# Steps\n1. Check users",
        requiredPermissions: [
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_EXPORT,
          PERMISSIONS.SYSTEM_USER_DELETE,
        ],
        agentIds: ["copilot"],
        status: "active",
        updatedAt: "2026-12-18T08:30:00.000Z",
      },
      {
        id: 2,
        slug: "legacy-check",
        name: "Legacy Check",
        description: "Retired procedure",
        contentMd: "# Old",
        requiredPermissions: [],
        agentIds: ["copilot"],
        status: "disabled",
        updatedAt: "2026-12-10T12:00:00.000Z",
      },
    ];

    server.use(
      api.get("/api/agents/skills", ({ response }) => response(200).json(skills)),
      api.get("/api/permissions", ({ response }) =>
        response(200).json({ items: PERMISSION_CATALOG_FIXTURE }),
      ),
    );

    renderConsole();

    expect(await screen.findByText("Weekly Department Review")).toBeDefined();
    expect(screen.getByText("dept-weekly-review")).toBeDefined();
    expect(screen.getByText(labels.statusActive)).toBeDefined();
    expect(screen.getByText(labels.statusDisabled)).toBeDefined();
    expect(screen.getByText(en.permissions[PERMISSIONS.SYSTEM_USER_LIST])).toBeDefined();
    expect(screen.getByText(en.permissions[PERMISSIONS.SYSTEM_USER_EXPORT])).toBeDefined();
    expect(screen.getByText("+1")).toBeDefined();
    expect(screen.getByText(labels.noPermissions)).toBeDefined();
    expect(screen.getAllByText(/2026/)).toHaveLength(2);
  });

  it("validates slug format and reserved built-in slug, enforces grantable permissions, and creates a skill", async () => {
    let skills: AgentSkillItem[] = [];
    let createdBody: Record<string, unknown> | undefined;

    server.use(
      api.get("/api/agents/skills", ({ response }) => response(200).json(skills)),
      api.get("/api/permissions", ({ response }) =>
        response(200).json({ items: PERMISSION_CATALOG_FIXTURE }),
      ),
      api.post("/api/agents/skills", async ({ request, response }) => {
        const body = (await request.json()) as Record<string, unknown>;
        createdBody = body;
        const created: AgentSkillItem = {
          id: 99,
          slug: body.slug as string,
          name: body.name as string,
          description: body.description as string,
          contentMd: body.contentMd as string,
          requiredPermissions: body.requiredPermissions as AgentSkillItem["requiredPermissions"],
          agentIds: ["copilot"],
          status: body.status as "active" | "disabled",
          updatedAt: "2026-12-18T10:00:00.000Z",
        };
        skills = [created];
        return response(201).json(created);
      }),
    );

    renderConsole();

    const [addButton] = await screen.findAllByRole("button", { name: labels.create });
    fireEvent.click(addButton!);

    const dialog = await screen.findByRole("dialog");
    const slugInput = within(dialog).getByLabelText(labels.slug, { exact: false });
    const nameInput = within(dialog).getByLabelText(labels.name, { exact: false });
    const descInput = within(dialog).getByLabelText(labels.skillDescription, { exact: false });
    const contentInput = within(dialog).getByLabelText(labels.contentMd, { exact: false });

    // Invalid uppercase slug shows validation message.
    fireEvent.change(slugInput, { target: { value: "Bad_Slug!" } });
    fireEvent.blur(slugInput);
    expect(await within(dialog).findByText(en.validation.skillSlugFormat)).toBeDefined();

    // Reserved built-in slug is rejected client-side.
    fireEvent.change(slugInput, { target: { value: "dept-audit-export" } });
    fireEvent.blur(slugInput);
    expect(await within(dialog).findByText(en.validation.reservedSkillSlug)).toBeDefined();

    // Non-grantable permission (`system:user:delete`) is disabled for this operator.
    const deletePermCheckbox = within(dialog).getByRole("checkbox", {
      name: /system:user:delete/i,
    });
    expect(deletePermCheckbox.getAttribute("aria-disabled")).toBe("true");

    // Search permission selector and select a grantable permission (`system:user:export`).
    const permSearch = within(dialog).getByRole("searchbox", { name: labels.permissionSearchAria });
    fireEvent.change(permSearch, { target: { value: "export" } });
    const exportPermCheckbox = within(dialog).getByRole("checkbox", {
      name: /system:user:export/i,
    });
    expect(exportPermCheckbox.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(exportPermCheckbox);

    // Fill valid fields and submit.
    fireEvent.change(slugInput, { target: { value: "daily-ops-check" } });
    fireEvent.change(nameInput, { target: { value: "Daily Ops Check" } });
    fireEvent.change(descInput, { target: { value: "Verify daily operations checklist" } });
    fireEvent.change(contentInput, { target: { value: "# Checklist\n- Review alerts" } });

    const submitButton = within(dialog).getByRole("button", { name: labels.create });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(createdBody).toEqual({
        slug: "daily-ops-check",
        name: "Daily Ops Check",
        description: "Verify daily operations checklist",
        contentMd: "# Checklist\n- Review alerts",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_EXPORT],
        agentIds: ["copilot"],
        status: "active",
      });
    });

    expect(await screen.findByText("Daily Ops Check")).toBeDefined();
  });

  it("edits an existing skill with locked slug, toggles status, and deletes after confirmation", async () => {
    let skills: AgentSkillItem[] = [
      {
        id: 1,
        slug: "ops-runbook",
        name: "Ops Runbook",
        description: "Incident checklist",
        contentMd: "# Incident steps",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
        agentIds: ["copilot"],
        status: "active",
        updatedAt: "2026-12-18T08:00:00.000Z",
      },
    ];
    let updatedPayload: Record<string, unknown> | undefined;
    let deletedSlug: string | undefined;

    server.use(
      api.get("/api/agents/skills", ({ response }) => response(200).json(skills)),
      api.get("/api/permissions", ({ response }) =>
        response(200).json({ items: PERMISSION_CATALOG_FIXTURE }),
      ),
      api.put("/api/agents/skills/{slug}", async ({ params, request, response }) => {
        const body = (await request.json()) as Record<string, unknown>;
        updatedPayload = body;
        const updated: AgentSkillItem = {
          ...skills[0]!,
          slug: params.slug,
          name: body.name as string,
          description: body.description as string,
          contentMd: body.contentMd as string,
          requiredPermissions: body.requiredPermissions as AgentSkillItem["requiredPermissions"],
          status: body.status as "active" | "disabled",
          updatedAt: "2026-12-18T09:00:00.000Z",
        };
        skills = [updated];
        return response(200).json(updated);
      }),
      api.delete("/api/agents/skills/{slug}", ({ params, response }) => {
        deletedSlug = params.slug;
        skills = [];
        return response(200).json({ deleted: true });
      }),
    );

    renderConsole();

    expect(await screen.findByText("Ops Runbook")).toBeDefined();

    // Open Edit dialog.
    fireEvent.click(screen.getByRole("button", { name: commonLabels.edit }));
    const dialog = await screen.findByRole("dialog");

    const slugInput = within(dialog).getByLabelText(new RegExp(labels.slug)) as HTMLInputElement;
    expect(slugInput.disabled).toBe(true);
    expect(slugInput.value).toBe("ops-runbook");

    // Toggle status to disabled and update name.
    fireEvent.change(within(dialog).getByLabelText(new RegExp(labels.name)), {
      target: { value: "Ops Runbook v2" },
    });
    fireEvent.click(within(dialog).getByRole("radio", { name: labels.statusDisabled }));
    fireEvent.click(within(dialog).getByRole("button", { name: commonLabels.save }));

    await waitFor(() => {
      expect(updatedPayload).toMatchObject({
        name: "Ops Runbook v2",
        status: "disabled",
      });
    });

    expect(await screen.findByText("Ops Runbook v2")).toBeDefined();
    expect(screen.getByText(labels.statusDisabled)).toBeDefined();

    // Open row overflow menu and click Delete -> ConfirmActionDialog.
    const rowMenuButton = screen.getByRole("button", { name: /row actions/i });
    fireEvent.click(rowMenuButton);
    const deleteMenuItem = await screen.findByRole("menuitem", { name: commonLabels.delete });
    fireEvent.click(deleteMenuItem);

    const confirmDialog = await screen.findByRole("alertdialog");
    expect(within(confirmDialog).getByText(labels.deleteTitle)).toBeDefined();
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: commonLabels.deleteConfirm }),
    );

    await waitFor(() => {
      expect(deletedSlug).toBe("ops-runbook");
    });

    expect(await screen.findByText(labels.emptyTitle)).toBeDefined();
  });

  it("gates create, edit, and delete controls by granular agent:skill:* permissions and blocks impersonation", async () => {
    const skills: AgentSkillItem[] = [
      {
        id: 1,
        slug: "readonly-skill",
        name: "Readonly Skill",
        description: "Visible to list-only users",
        contentMd: "# Readonly",
        requiredPermissions: [],
        agentIds: ["copilot"],
        status: "active",
        updatedAt: "2026-12-18T08:00:00.000Z",
      },
    ];

    server.use(api.get("/api/agents/skills", ({ response }) => response(200).json(skills)));

    renderConsole({
      authz: makeAuthz({
        permissions: [PERMISSIONS.AGENT_SKILL_LIST],
      }),
    });

    expect(await screen.findByText("Readonly Skill")).toBeDefined();
    expect(screen.queryByRole("button", { name: labels.create })).toBeNull();
    expect(screen.queryByRole("button", { name: commonLabels.edit })).toBeNull();
    expect(screen.queryByRole("button", { name: /row actions/i })).toBeNull();

    cleanup();

    // Impersonated session shows blocked alert and does not expose mutation controls.
    renderConsole({ impersonated: true });
    expect(screen.getByText(labels.impersonationBlockedTitle)).toBeDefined();
    expect(screen.queryByRole("button", { name: labels.create })).toBeNull();
  });
});
