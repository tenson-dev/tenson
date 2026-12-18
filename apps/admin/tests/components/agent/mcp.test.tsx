// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PERMISSIONS } from "@workspace/shared";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMcpConsole } from "@/components/agent/mcp-console";
import type { AgentMcpServerItem } from "@/components/agent/mcp-server-form-dialog";
import { GenericMcpApproval, GenericMcpToolTrace } from "@/components/agent/mcp-tool-cards";
import type { PermissionCatalogItem } from "@/components/agent/permission-selector";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/authz";

import { bindTestRegionalPreferences } from "../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../support/api-server"));

const labels = en.agent.mcp;
const commonLabels = en.system.common;
const copilotLabels = en.shell.copilot;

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
];

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["mcp_admin"],
    permissions: [
      PERMISSIONS.AGENT_MCP_LIST,
      PERMISSIONS.AGENT_MCP_CREATE,
      PERMISSIONS.AGENT_MCP_UPDATE,
      PERMISSIONS.AGENT_MCP_DELETE,
      PERMISSIONS.AGENT_MCP_TEST,
      PERMISSIONS.SYSTEM_USER_LIST,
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
          <AgentMcpConsole impersonated={impersonated} />
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}

describe("MCP Tool Sources Console (/agent/mcp)", () => {
  it("lists MCP tool sources with transport, status, approved count, auth header names (no plaintext secrets), and test status", async () => {
    const items: AgentMcpServerItem[] = [
      {
        id: 1,
        slug: "helpdesk",
        name: "Helpdesk Gateway",
        description: "Support ticket bridge",
        transport: "http",
        url: "https://mcp.example.test/helpdesk",
        authHeaderNames: ["Authorization", "x-tenant-key"],
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
        agentIds: ["copilot"],
        toolPolicy: [
          { name: "readTicket", enabled: true, riskLevel: "read" },
          { name: "closeTicket", enabled: false, riskLevel: "write" },
        ],
        timeoutMs: 10_000,
        status: "active",
        lastTestedAt: "2026-12-18T08:00:00.000Z",
        lastTestError: null,
        createdAt: "2026-12-17T08:00:00.000Z",
        updatedAt: "2026-12-18T08:00:00.000Z",
      },
    ];

    server.use(
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json(items)),
      api.get("/api/permissions", ({ response }) =>
        response(200).json({ items: PERMISSION_CATALOG_FIXTURE }),
      ),
    );

    renderConsole();

    expect(await screen.findByText("Helpdesk Gateway")).toBeDefined();
    expect(screen.getByText("helpdesk")).toBeDefined();
    expect(screen.getByText("http")).toBeDefined();
    expect(screen.getByText("1 / 2 enabled")).toBeDefined();
    expect(screen.getByText("Authorization")).toBeDefined();
    expect(screen.getByText("x-tenant-key")).toBeDefined();
    expect(screen.getByText(labels.testPassed)).toBeDefined();
  });

  it("creates an MCP tool source (HTTP/SSE only, never stdio), rotates/clears auth headers on edit, discovers & saves tool allowlist, and deletes after confirmation", async () => {
    let servers: AgentMcpServerItem[] = [];
    let createdPayload: Record<string, unknown> | undefined;
    let updatedPayloads: Array<Record<string, unknown>> = [];
    let deletedSlug: string | undefined;

    server.use(
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json(servers)),
      api.get("/api/permissions", ({ response }) =>
        response(200).json({ items: PERMISSION_CATALOG_FIXTURE }),
      ),
      api.post("/api/agents/mcp-servers", async ({ request, response }) => {
        const body = (await request.json()) as Record<string, unknown>;
        createdPayload = body;
        const headers = body.authHeaders as Record<string, string> | undefined;
        const created: AgentMcpServerItem = {
          id: 10,
          slug: body.slug as string,
          name: body.name as string,
          description: (body.description as string | null) ?? null,
          transport: body.transport as "http" | "sse",
          url: body.url as string,
          authHeaderNames: headers ? Object.keys(headers).sort() : [],
          requiredPermissions:
            body.requiredPermissions as AgentMcpServerItem["requiredPermissions"],
          agentIds: ["copilot"],
          toolPolicy: [],
          timeoutMs: body.timeoutMs as number,
          status: "disabled",
          lastTestedAt: null,
          lastTestError: null,
          createdAt: "2026-12-18T10:00:00.000Z",
          updatedAt: "2026-12-18T10:00:00.000Z",
        };
        servers = [created];
        return response(201).json(created);
      }),
      api.post("/api/agents/mcp-servers/{slug}/test", ({ response }) => {
        const testedAt = "2026-12-18T10:05:00.000Z";
        servers = servers.map((item) => ({ ...item, lastTestedAt: testedAt, lastTestError: null }));
        return response(200).json({
          ok: true,
          testedAt,
          error: null,
          tools: [
            {
              name: "readTicket",
              description: "Fetch support ticket",
              inputSchema: { type: "object", properties: { id: { type: "string" } } },
              enabled: false,
              riskLevel: "write",
              previouslyConfigured: false,
            },
            {
              name: "closeTicket",
              description: "Close support ticket",
              inputSchema: { type: "object", properties: { id: { type: "string" } } },
              enabled: false,
              riskLevel: "write",
              previouslyConfigured: false,
            },
          ],
        });
      }),
      api.put("/api/agents/mcp-servers/{slug}", async ({ params, request, response }) => {
        const body = (await request.json()) as Record<string, unknown>;
        updatedPayloads.push(body);
        const current = servers.find((item) => item.slug === params.slug)!;
        const nextHeaderNames = body.clearAuthHeaders
          ? []
          : body.authHeaders
            ? Object.keys(body.authHeaders as Record<string, string>).sort()
            : current.authHeaderNames;
        const updated: AgentMcpServerItem = {
          ...current,
          name: body.name as string,
          description: (body.description as string | null) ?? null,
          transport: body.transport as "http" | "sse",
          url: body.url as string,
          authHeaderNames: nextHeaderNames,
          requiredPermissions:
            body.requiredPermissions as AgentMcpServerItem["requiredPermissions"],
          toolPolicy: body.toolPolicy as AgentMcpServerItem["toolPolicy"],
          timeoutMs: body.timeoutMs as number,
          status: body.status as "active" | "disabled",
          updatedAt: "2026-12-18T10:06:00.000Z",
        };
        servers = [updated];
        return response(200).json(updated);
      }),
      api.delete("/api/agents/mcp-servers/{slug}", ({ params, response }) => {
        deletedSlug = params.slug;
        servers = [];
        return response(200).json({ deleted: true });
      }),
    );

    renderConsole();

    // 1. Open create dialog and verify only HTTP / SSE transports exist (never stdio).
    const [addBtn] = await screen.findAllByRole("button", { name: labels.create });
    fireEvent.click(addBtn!);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("radio", { name: labels.transportHttp })).toBeDefined();
    expect(within(dialog).getByRole("radio", { name: labels.transportSse })).toBeDefined();
    expect(within(dialog).queryByRole("radio", { name: /stdio/i })).toBeNull();

    // Fill fields + custom auth header + grantable permission.
    fireEvent.change(within(dialog).getByLabelText(labels.slug, { exact: false }), {
      target: { value: "helpdesk" },
    });
    fireEvent.change(within(dialog).getByLabelText(labels.name, { exact: false }), {
      target: { value: "Helpdesk Gateway" },
    });
    fireEvent.change(within(dialog).getByLabelText(labels.url, { exact: false }), {
      target: { value: "https://mcp.example.test/mcp" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: labels.addHeader }));
    fireEvent.change(within(dialog).getByPlaceholderText(labels.authHeaderNamePlaceholder), {
      target: { value: "Authorization" },
    });
    fireEvent.change(within(dialog).getByPlaceholderText(labels.authHeaderValuePlaceholder), {
      target: { value: "Bearer top-secret" },
    });

    fireEvent.click(within(dialog).getByRole("button", { name: labels.create }));
    await waitFor(() => {
      expect(createdPayload).toMatchObject({
        slug: "helpdesk",
        name: "Helpdesk Gateway",
        transport: "http",
        url: "https://mcp.example.test/mcp",
        authHeaders: { Authorization: "Bearer top-secret" },
      });
    });

    expect(await screen.findByText("Helpdesk Gateway")).toBeDefined();

    // 2. Open "Test & approve tools" sheet, run discovery, approve readTicket as read-only, save.
    fireEvent.click(screen.getByRole("button", { name: labels.discoverAction }));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: labels.runTest }));

    expect(await within(sheet).findByText("readTicket")).toBeDefined();
    expect(within(sheet).getByText("closeTicket")).toBeDefined();

    const readCheckbox = within(sheet).getByRole("checkbox", { name: /readTicket/i });
    fireEvent.click(readCheckbox);
    const readRiskGroup = within(sheet).getByRole("radiogroup", {
      name: "Risk level for readTicket",
    });
    fireEvent.click(within(readRiskGroup).getByRole("radio", { name: labels.riskRead }));

    fireEvent.click(within(sheet).getByRole("button", { name: labels.savePolicy }));
    await waitFor(() => {
      expect(updatedPayloads.at(-1)?.toolPolicy).toEqual([
        expect.objectContaining({ name: "readTicket", enabled: true, riskLevel: "read" }),
        expect.objectContaining({ name: "closeTicket", enabled: false, riskLevel: "write" }),
      ]);
    });

    // 3. Edit server to clear auth headers without seeing old secret value.
    fireEvent.click(screen.getByRole("button", { name: commonLabels.edit }));
    const editDialog = await screen.findByRole("dialog");
    expect(within(editDialog).queryByDisplayValue("Bearer top-secret")).toBeNull();
    fireEvent.click(within(editDialog).getByRole("radio", { name: labels.authHeadersModeClear }));
    fireEvent.click(within(editDialog).getByRole("button", { name: commonLabels.save }));

    await waitFor(() => {
      expect(updatedPayloads.at(-1)).toMatchObject({ clearAuthHeaders: true });
    });

    // 4. Delete server with confirmation.
    fireEvent.click(screen.getByRole("button", { name: /row actions/i }));
    fireEvent.click(await screen.findByRole("menuitem", { name: commonLabels.delete }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: commonLabels.deleteConfirm }),
    );
    await waitFor(() => {
      expect(deletedSlug).toBe("helpdesk");
    });
  });

  it("renders generic MCP HITL approval and tool trace cards cleanly for any namespaced MCP tool", () => {
    const resolveInterrupt = vi.fn();
    render(
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <div className="space-y-4">
          <GenericMcpApproval
            interrupt={{
              id: "int_mcp_1",
              toolName: "mcp__helpdesk__archiveTicket",
              status: "pending",
              canResolve: true,
              originalArgs: { ticketId: "TK-42", reason: "Resolved" },
              resolveInterrupt,
            }}
          />
          <GenericMcpToolTrace
            part={{
              name: "mcp__helpdesk__readTicket",
              arguments: JSON.stringify({ ticketId: "TK-42" }),
            }}
            result={{
              state: "complete",
              outcome: "approved",
              content: { status: "open" },
            }}
          />
        </div>
      </IntlProvider>,
    );

    expect(screen.getByText(copilotLabels.mcpApprovalTitle)).toBeDefined();
    expect(screen.getByText("helpdesk")).toBeDefined();
    expect(screen.getByText("archiveTicket")).toBeDefined();
    expect(screen.getByText("mcp__helpdesk__archiveTicket")).toBeDefined();
    expect(screen.getByText(/TK-42/)).toBeDefined();
    expect(screen.getByText("Approval ID: int_mcp_1")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: copilotLabels.approve }));
    expect(resolveInterrupt).toHaveBeenCalledWith(true, { payload: {} });

    expect(screen.getByText("helpdesk / readTicket")).toBeDefined();
    expect(screen.getByText(copilotLabels.mcpToolCompleted)).toBeDefined();
  });
});
