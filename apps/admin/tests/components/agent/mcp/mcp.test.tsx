// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentMcpConsole } from "@/components/agent/mcp/mcp-console";
import { GenericMcpApproval, GenericMcpToolTrace } from "@/components/agent/mcp/mcp-tool-cards";
import type { AgentMcpServerItem } from "@/components/agent/mcp/mcp-types";
import type { PermissionCatalogItem } from "@/components/agent/shared/permission-selector";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { confirmAgentAction } from "../../../support/agent-confirmation";
import { catalogs } from "../../../support/locales";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server } = await vi.hoisted(() => import("../../../support/api-server"));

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

const gateway: AgentMcpServerItem = {
  id: 1,
  oauthConfig: null,
  hasOAuthClientSecret: false,
  resourcePolicy: [],
  promptPolicy: [],
  slug: "helpdesk",
  name: "Helpdesk Gateway",
  description: "Support ticket bridge",
  transport: "http",
  url: "https://mcp.example.test/helpdesk",
  authMode: "header",
  authHeaderName: "Authorization",
  customHeaders: {},
  authHeaderNames: ["Authorization", "x-tenant-key"],
  requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
  boundAgents: [{ slug: "copilot", name: "Copilot", published: true, draft: false }],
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
};

describe("MCP Tool Sources Console (/agent/mcp)", () => {
  it("lists MCP tool sources with transport, status, approved count, auth header names (no plaintext secrets), and test status", async () => {
    const items = [gateway];
    const toggle = vi.fn();
    server.use(
      api.patch("/api/agents/mcp-servers/{slug}/status", async ({ request, response }) => {
        const body = await request.json();
        toggle(body);
        items[0] = { ...items[0]!, status: "disabled" };
        return response(200).json(items[0]);
      }),
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json(items)),
      api.get("/api/agents/mcp-servers/options", ({ response }) =>
        response(200).json({
          permissions: PERMISSION_CATALOG_FIXTURE,
        }),
      ),
    );

    renderConsole();

    expect(await screen.findByText("Helpdesk Gateway")).toBeDefined();
    expect(screen.getByText("helpdesk")).toBeDefined();
    const card = within(screen.getByRole("article", { name: "Helpdesk Gateway" }));
    expect(card.getByText(labels.transportHttp)).toBeDefined();
    expect(await card.findByText("Copilot")).toBeDefined();
    expect(card.getByText("Authorization")).toBeDefined();
    expect(card.getByText("x-tenant-key")).toBeDefined();
    expect(card.getByText(labels.testPassed)).toBeDefined();
    fireEvent.click(card.getByRole("switch", { name: "Disable Helpdesk Gateway (helpdesk)" }));
    await waitFor(() => expect(toggle).toHaveBeenCalledWith({ status: "disabled" }));
    await waitFor(() =>
      expect(screen.getByRole("article").hasAttribute("data-disabled")).toBe(true),
    );
    fireEvent.click(screen.getByRole("tab", { name: /^Active/ }));
    expect(screen.queryByRole("article")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Disabled/ }));
    fireEvent.click(screen.getByRole("radio", { name: labels.transportSse }));
    expect(screen.queryByRole("article")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: labels.transportHttp }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "absent" } });
    expect(screen.queryByRole("article")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "helpdesk" } });
    expect(
      within(screen.getByRole("article")).getByRole("button", {
        name: "1 / 2 tools enabled Helpdesk Gateway (helpdesk)",
      }),
    ).toBeDefined();
  });

  it("protects unsaved connection and approval edits when switching steps or closing", async () => {
    server.use(
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json([gateway])),
      api.get("/api/agents/mcp-servers/options", ({ response }) =>
        response(200).json({ permissions: [] }),
      ),
    );
    renderConsole();
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit Helpdesk Gateway (helpdesk)" }),
    );
    const ui = within(await screen.findByRole("dialog"));
    fireEvent.input(await ui.findByDisplayValue(gateway.name), { target: { value: "Draft" } });
    fireEvent.click(ui.getByRole("button", { name: copilotLabels.cancel }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(ui.getByDisplayValue("Draft")).toBeDefined();
    fireEvent.click(ui.getByRole("button", { name: labels.approval }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    fireEvent.click(await ui.findByRole("checkbox", { name: /readTicket/ }));
    fireEvent.click(ui.getByRole("button", { name: labels.connection }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await ui.findByDisplayValue(gateway.name)).toBeDefined();
    fireEvent.click(ui.getByRole("button", { name: labels.approval }));
    const tool = await ui.findByRole("checkbox", { name: /readTicket/, checked: true });
    fireEvent.click(tool);
    fireEvent.keyDown(tool, { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(tool.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(ui.getByRole("button", { name: copilotLabels.cancel }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the policy on a failed refresh and can revoke all tools after an empty discovery", async () => {
    const saved = vi.fn();
    let online = false;
    server.use(
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json([gateway])),
      api.get("/api/agents/mcp-servers/options", ({ response }) =>
        response(200).json({ permissions: [] }),
      ),
      api.post("/api/agents/mcp-servers/{slug}/test", ({ response }) =>
        response(200).json({
          ok: online,
          error: online ? null : "Gateway unavailable",
          testedAt: "2026-12-18T10:05:00.000Z",
          tools: [],
          resources: [],
          prompts: [],
        }),
      ),
      api.put("/api/agents/mcp-servers/{slug}", async ({ request, response }) => {
        saved(await request.json());
        return response(200).json({ ...gateway, toolPolicy: [] });
      }),
    );
    renderConsole();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "1 / 2 tools enabled Helpdesk Gateway (helpdesk)",
      }),
    );
    const ui = within(await screen.findByRole("dialog"));
    fireEvent.click(ui.getByRole("button", { name: labels.runTest }));
    expect(await ui.findByText("Gateway unavailable")).toBeDefined();
    expect(ui.getByText("readTicket")).toBeDefined();
    online = true;
    fireEvent.click(ui.getByRole("button", { name: labels.runTest }));
    expect(await ui.findByText(labels.noDiscoveredTools)).toBeDefined();
    expect(ui.queryByText("Gateway unavailable")).toBeNull();
    fireEvent.click(ui.getByRole("button", { name: labels.savePolicy }));
    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith(expect.objectContaining({ toolPolicy: [] })),
    );
  });

  it("creates an MCP tool source (HTTP/SSE only, never stdio), rotates/clears auth headers on edit, discovers & saves tool allowlist, and deletes after confirmation", async () => {
    let servers: AgentMcpServerItem[] = [];
    let createdPayload: Record<string, unknown> | undefined;
    let updatedPayloads: Array<Record<string, unknown>> = [];
    let deletedSlug: string | undefined;

    server.use(
      api.get("/api/agents/mcp-servers", ({ response }) => response(200).json(servers)),
      api.get("/api/agents/mcp-servers/options", ({ response }) =>
        response(200).json({
          permissions: PERMISSION_CATALOG_FIXTURE,
        }),
      ),
      api.post("/api/agents/mcp-servers", async ({ request, response }) => {
        const body = (await request.json()) as Record<string, unknown>;
        createdPayload = body;

        const created: AgentMcpServerItem = {
          boundAgents: [],
          id: 10,
          oauthConfig: null,
          hasOAuthClientSecret: false,
          resourcePolicy: [],
          promptPolicy: [],
          slug: body.slug as string,
          name: body.name as string,
          description: (body.description as string | null) ?? null,
          transport: body.transport as "http" | "sse",
          url: body.url as string,
          authMode: "header",
          authHeaderName: "Authorization",
          authHeaderNames: ["Authorization"],
          customHeaders: { "X-Team": "Support" },
          requiredPermissions:
            body.requiredPermissions as AgentMcpServerItem["requiredPermissions"],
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
          resources: [],
          prompts: [],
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
        const updated: AgentMcpServerItem = {
          ...current,
          name: body.name as string,
          description: (body.description as string | null) ?? null,
          transport: body.transport as "http" | "sse",
          url: body.url as string,
          ...(body.clearAuthSecret
            ? { authMode: "none" as const, authHeaderNames: [], authHeaderName: null }
            : {}),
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

    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: labels.create })).toHaveLength(2),
    );
    fireEvent.click(screen.getAllByRole("button", { name: labels.create })[1]!);
    const sheet = await screen.findByRole("dialog");
    const ui = within(sheet);
    expect(ui.getByRole("radio", { name: labels.transportHttp })).toBeDefined();
    expect(ui.getByRole("radio", { name: labels.transportSse })).toBeDefined();
    expect(ui.queryByRole("radio", { name: /stdio/i })).toBeNull();
    fireEvent.input(ui.getByLabelText(labels.name, { exact: false }), {
      target: { value: "Helpdesk Gateway" },
    });
    const slug = ui.getByLabelText<HTMLInputElement>(labels.slug, { exact: false });
    expect(slug.value).toBe("helpdesk-gateway");
    fireEvent.input(slug, { target: { value: "helpdesk" } });
    fireEvent.input(ui.getByLabelText(labels.name, { exact: false }), {
      target: { value: "Helpdesk API" },
    });
    fireEvent.input(ui.getByLabelText(labels.url, { exact: false }), {
      target: { value: "https://mcp.example.test/mcp" },
    });
    expect(ui.queryByRole("checkbox", { name: "Support Agent" })).toBeNull();
    fireEvent.click(ui.getByRole("radio", { name: labels.authHeaders }));
    const secret = ui.getByPlaceholderText<HTMLInputElement>(labels.authHeaderValuePlaceholder);
    expect(secret.type).toBe("password");
    fireEvent.input(secret, { target: { value: "Bearer top-secret" } });
    fireEvent.click(ui.getByRole("button", { name: labels.addHeader }));
    fireEvent.change(ui.getByPlaceholderText("X-Team"), { target: { value: "X-Team" } });
    fireEvent.click(ui.getByRole("button", { name: labels.saveNext }));
    expect(await ui.findByText(/Enter both a header name and a value/)).toBeDefined();
    expect(createdPayload).toBeUndefined();
    fireEvent.change(ui.getByPlaceholderText("Header value"), { target: { value: "Support" } });
    fireEvent.change(ui.getByPlaceholderText("X-Team"), { target: { value: "" } });
    fireEvent.click(ui.getByRole("button", { name: labels.saveNext }));
    expect(await ui.findByText(/Enter both a header name and a value/)).toBeDefined();
    expect(createdPayload).toBeUndefined();
    fireEvent.change(ui.getByPlaceholderText("X-Team"), { target: { value: "X-Team" } });
    fireEvent.click(ui.getByRole("button", { name: /Advanced/ }));
    const timeout = await ui.findByLabelText<HTMLInputElement>(labels.timeoutSeconds, {
      exact: false,
      selector: "input",
    });
    expect(timeout.value).toBe("10");
    fireEvent.input(timeout, { target: { value: "7.5" } });
    fireEvent.blur(timeout);
    fireEvent.click(await ui.findByRole("checkbox", { name: /system:user:list/ }));
    fireEvent.click(ui.getByRole("button", { name: labels.saveNext }));
    await waitFor(() =>
      expect(createdPayload).toMatchObject({
        slug: "helpdesk",
        name: "Helpdesk API",
        transport: "http",
        url: "https://mcp.example.test/mcp",
        authMode: "header",
        authHeaderName: "Authorization",
        authHeaderValue: "Bearer top-secret",
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
        status: "disabled",
        customHeaders: { "X-Team": "Support" },
        timeoutMs: 7500,
      }),
    );
    expect(await ui.findByText("readTicket")).toBeDefined();
    expect(screen.getByRole("dialog")).toBe(sheet);
    fireEvent.click(ui.getByRole("button", { name: labels.connection }));
    expect(ui.getByDisplayValue<HTMLInputElement>("helpdesk").disabled).toBe(true);
    expect(ui.queryByDisplayValue("Bearer top-secret")).toBeNull();
    expect(
      ui.getByLabelText<HTMLInputElement>(labels.timeoutSeconds, {
        exact: false,
        selector: "input",
      }).value,
    ).toBe("7.5");
    fireEvent.click(ui.getByRole("button", { name: labels.approval }));
    expect(within(sheet).getByText("closeTicket")).toBeDefined();

    const readCheckbox = within(sheet).getByRole("checkbox", { name: /readTicket/i });
    fireEvent.click(readCheckbox);
    const readRiskGroup = within(sheet).getByRole("radiogroup", {
      name: "Risk level for readTicket",
    });
    fireEvent.click(within(readRiskGroup).getByRole("radio", { name: labels.riskRead }));

    fireEvent.change(ui.getByRole("searchbox", { name: labels.toolSearchAria }), {
      target: { value: "read" },
    });
    expect(ui.queryByText("closeTicket")).toBeNull();
    fireEvent.click(ui.getByRole("button", { name: labels.saveEnable }));
    await waitFor(() => {
      expect(updatedPayloads.at(-1)?.status).toBe("active");
      expect(updatedPayloads.at(-1)).not.toHaveProperty("authHeaderValue");
      expect(updatedPayloads.at(-1)?.toolPolicy).toEqual([
        expect.objectContaining({ name: "readTicket", enabled: true, riskLevel: "read" }),
        expect.objectContaining({ name: "closeTicket", enabled: false, riskLevel: "write" }),
      ]);
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      screen.getByRole("button", { name: "1 / 2 tools enabled Helpdesk API (helpdesk)" }),
    );
    const tools = within(await screen.findByRole("dialog"));
    expect(tools.getByRole("checkbox", { name: /readTicket/ }).getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(tools.getByRole("button", { name: copilotLabels.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Edit Helpdesk API (helpdesk)" }));
    const editDialog = await screen.findByRole("dialog");
    expect(within(editDialog).queryByDisplayValue("Bearer top-secret")).toBeNull();
    fireEvent.click(within(editDialog).getByRole("radio", { name: labels.authHeadersModeClear }));
    fireEvent.click(within(editDialog).getByRole("button", { name: labels.saveNext }));

    await waitFor(() => {
      expect(updatedPayloads.at(-1)).toMatchObject({ clearAuthSecret: true });
    });

    fireEvent.click(await within(editDialog).findByRole("button", { name: copilotLabels.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Actions for Helpdesk API (helpdesk)" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: commonLabels.delete }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: commonLabels.deleteConfirm }),
    );
    await waitFor(() => {
      expect(deletedSlug).toBe("helpdesk");
    });
  });

  it.each([
    ["en-US", "reject", "Prevent mcp__helpdesk__archiveTicket from running for this request."],
    ["en-US", "approve", "Allow mcp__helpdesk__archiveTicket to run."],
    ["zh-CN", "reject", "拒绝本次工具「mcp__helpdesk__archiveTicket」的执行请求。"],
    ["zh-CN", "approve", "允许执行工具「mcp__helpdesk__archiveTicket」。"],
    ["ja-JP", "reject", "今回のツール「mcp__helpdesk__archiveTicket」の実行要求を却下します。"],
    ["ja-JP", "approve", "ツール「mcp__helpdesk__archiveTicket」の実行を許可します。"],
  ] as const)("guards the %s chat approval decision %s", async (locale, decision, consequence) => {
    const resolveInterrupt = vi.fn();
    render(
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
        <GenericMcpApproval
          interrupt={{
            id: "int_mcp_1",
            toolName: "mcp__helpdesk__archiveTicket",
            status: "pending",
            canResolve: true,
            originalArgs: { ticketId: "TK-42" },
            resolveInterrupt,
          }}
        />
      </IntlProvider>,
    );
    await confirmAgentAction(catalogs[locale].shell.copilot[decision], consequence, () => {
      expect(resolveInterrupt).not.toHaveBeenCalled();
    });
    expect(resolveInterrupt).toHaveBeenCalledExactlyOnceWith(decision === "approve", {
      payload: {},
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
