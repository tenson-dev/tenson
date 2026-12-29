// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { McpAuthorizationsPanel } from "@/components/account/mcp-authorizations-panel";
import { AgentAttachmentComposer } from "@/components/agent/attachments/attachment-composer";
import { McpServerSheet } from "@/components/agent/mcp/mcp-server-sheet";
import type { AgentMcpServerItem } from "@/components/agent/mcp/mcp-types";
import en from "@/i18n/messages/en-US";
import { type AuthzMe, AuthzProvider } from "@/lib/auth/authz";

import { confirmAgentAction } from "../../../support/agent-confirmation";
import { catalogs } from "../../../support/locales";
import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

const { api, server, requestPaths, agentCapabilities, agentAttachmentCapabilities } =
  await vi.hoisted(() => import("../../../support/api-server"));

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleCodes: ["mcp_admin"],
    permissions: [
      PERMISSIONS.AGENT_CHAT,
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

function mount(element: React.ReactNode, locale: keyof typeof catalogs = "en-US") {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <IntlProvider locale={locale} messages={catalogs[locale]} timeZone="UTC">
        <AuthzProvider initialAuthz={makeAuthz()}>{element}</AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
}
const gateway: AgentMcpServerItem = {
  id: 1,
  slug: "docs",
  name: "Docs",
  description: null,
  transport: "http",
  url: "https://docs.example/mcp",
  authMode: "oauth2",
  oauthConfig: {
    authorizationUrl: "https://docs.example/authorize",
    tokenUrl: "https://docs.example/token",
    clientId: "docs-app",
    scopes: ["docs.read"],
  },
  hasOAuthClientSecret: true,
  authHeaderName: null,
  authHeaderNames: [],
  customHeaders: {},
  boundAgents: [{ slug: "copilot", name: "Copilot", published: true, draft: false }],
  requiredPermissions: [],
  toolPolicy: [],
  resourcePolicy: [],
  promptPolicy: [],
  status: "active",
  timeoutMs: 10000,
  lastTestedAt: null,
  lastTestError: null,
  createdAt: "2026-01-01",
  updatedAt: "2026-01-01",
};
describe("Personal MCP connections", () => {
  it("keeps the saved OAuth client secret write-only and allows replacement or clearing", async () => {
    server.use(
      api.get("/api/me/mcp-authorizations", ({ response }) =>
        response(200).json([{ name: "Docs", slug: "docs", expiresAt: null, status: "authorized" }]),
      ),
    );
    mount(
      <McpServerSheet
        initialServer={gateway}
        initialStep={1}
        options={{ permissions: [] }}
        onClose={() => {}}
      />,
    );
    expect(await screen.findByRole("radio", { name: "OAuth 2.1" })).toBeDefined();
    expect(screen.getByDisplayValue("docs-app")).toBeDefined();
    expect(screen.getByDisplayValue("https://docs.example/token")).toBeDefined();
    expect(screen.getByDisplayValue("https://docs.example/authorize")).toBeDefined();
    expect(screen.getByDisplayValue("docs.read")).toBeDefined();
    expect(screen.getByText(/mcp-oauth\/callback/)).toBeDefined();
    expect(await screen.findByText("Authorized")).toBeDefined();
    fireEvent.click(screen.getByRole("radio", { name: en.agent.mcp.authHeadersModeReplace }));
    const secret = screen.getByLabelText<HTMLInputElement>(/Client secret/, {
      selector: "input",
    });
    expect(secret.type).toBe("password");
    expect(secret.value).toBe("");
    fireEvent.click(screen.getByRole("radio", { name: en.agent.mcp.authHeadersModeClear }));
    expect(screen.queryByLabelText(/Client secret/, { selector: "input" })).toBeNull();
  });
  it("saves the three approval lists together, preserving choices when switching tabs", async () => {
    const save = vi.fn();
    server.use(
      api.post("/api/agents/mcp-servers/{slug}/test", ({ response }) =>
        response(200).json({
          ok: true,
          error: null,
          testedAt: "2026-12-01T12:00:00Z",
          tools: [
            {
              name: "search",
              enabled: false,
              previouslyConfigured: false,
              riskLevel: "write",
              description: "Search",
              inputSchema: {},
            },
          ],
          resources: [
            { name: "Guide", uri: "docs://guide", enabled: false, previouslyConfigured: false },
          ],
          prompts: [{ name: "Summary", enabled: false, previouslyConfigured: false }],
        }),
      ),
      api.put("/api/agents/mcp-servers/{slug}", async ({ request, response }) => {
        save(await request.json());
        return response(200).json(gateway);
      }),
    );
    mount(<McpServerSheet initialServer={gateway} initialStep={2} onClose={() => {}} />);
    expect(await screen.findByRole("tab", { name: /Tools.*1/ })).toBeDefined();
    for (const [name, entry] of [
      [/Resources.*1/, /Guide/],
      [/Prompts.*1/, /Summary/],
    ] as const) {
      fireEvent.click(screen.getByRole("tab", { name }));
      fireEvent.click(await screen.findByRole("checkbox", { name: entry }));
    }
    fireEvent.click(screen.getByRole("button", { name: en.agent.mcp.savePolicy }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          toolPolicy: [expect.objectContaining({ name: "search", enabled: false })],
          resourcePolicy: [expect.objectContaining({ uri: "docs://guide", enabled: true })],
          promptPolicy: [expect.objectContaining({ name: "Summary", enabled: true })],
        }),
      ),
    );
  });
  it.each([
    ["zh-CN", "确认撤销"],
    ["en-US", "Confirm revocation"],
    ["ja-JP", "取り消しを確定"],
  ] as const)(
    "shows personal connection status and revokes only the selected authorization in %s",
    async (locale, confirm) => {
      const t = catalogs[locale].agent.mcp;
      let authorized = true;
      server.use(
        api.get("/api/me/mcp-authorizations", ({ response }) =>
          response(200).json([
            {
              slug: "docs",
              name: "Docs",
              status: authorized ? "authorized" : "unauthorized",
              expiresAt: null,
            },
            {
              slug: "calendar",
              name: "Calendar",
              status: "expired",
              expiresAt: "2025-01-01T00:00:00Z",
            },
          ]),
        ),
        api.delete("/api/me/mcp-authorizations/{slug}", ({ params, response }) => {
          if (params.slug === "docs") authorized = false;
          return response(200).json({ deleted: true });
        }),
      );
      mount(<McpAuthorizationsPanel />, locale);
      expect(await screen.findByText(t.authorized)).toBeDefined();
      expect(screen.getByText(t.expired)).toBeDefined();
      expect(screen.getByRole("button", { name: t.authorize })).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: t.revokeName.replace("{name}", "Docs") }));
      await screen.findByRole("alertdialog");
      await confirmAgentAction(confirm, t.accountHelp, () => {
        expect(requestPaths("DELETE")).toEqual([]);
        expect(authorized).toBe(true);
      });
      expect(await screen.findByText(t.unauthorized)).toBeDefined();
      expect(requestPaths("DELETE")).toEqual(["/api/me/mcp-authorizations/docs"]);
      expect(screen.getByText(t.expired)).toBeDefined();
    },
  );
  it("inserts an approved prompt as editable text and links to missing authorizations", async () => {
    server.use(
      agentCapabilities(),
      agentAttachmentCapabilities(),
      api.get("/api/agents/{agentId}/skills", ({ response }) => response(200).json([])),
      api.get("/api/agents/{agentId}/prompts", ({ response }) =>
        response(200).json({
          authNeeded: [{ slug: "drive", name: "Drive" }],
          prompts: [
            { slug: "docs", name: "summary", arguments: [{ name: "topic", required: true }] },
          ],
        }),
      ),
      api.post("/api/agents/{agentId}/prompts/resolve", async ({ response, request }) => {
        const body = await request.json();
        expect(body).toEqual({ slug: "docs", name: "summary", arguments: { topic: "fees" } });
        return response(200).json({ text: "Summarize fees" });
      }),
    );
    const send = vi.fn(async () => ({ accepted: true, clearSkill: true }));
    mount(
      <AgentAttachmentComposer
        agentId="copilot"
        threadId="prompt-thread"
        onSend={send}
        onSendAttachments={vi.fn(async () => ({ accepted: false as const }))}
        loading={false}
        streaming={false}
        onStop={vi.fn()}
        labels={{ message: "Message", send: "Send", stop: "Stop" }}
      />,
    );
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Please /" } });
    expect((await screen.findByRole("link", { name: /Drive/ })).getAttribute("href")).toContain(
      "/account?tab=mcp",
    );
    fireEvent.click(await screen.findByRole("option", { name: /summary/ }));
    fireEvent.change(await screen.findByLabelText(/topic/), { target: { value: "fees" } });
    fireEvent.click(screen.getByRole("button", { name: "Insert prompt" }));
    await waitFor(() => expect(box.value).toBe("Please Summarize fees"));
    expect(send).not.toHaveBeenCalled();
  });
});
