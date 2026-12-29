// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiComponents } from "@tenson/api-client";
import { PERMISSIONS } from "@tenson/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { act, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentMcpConsole } from "@/components/agent/mcp/mcp-console";
import { parseMcpJson } from "@/components/agent/mcp/mcp-json-import";
import { McpServerSheet } from "@/components/agent/mcp/mcp-server-sheet";
import type { AgentMcpServerItem } from "@/components/agent/mcp/mcp-types";
import en from "@/i18n/messages/en-US";
import { AuthzProvider } from "@/lib/auth/authz";

import { bindTestRegionalPreferences } from "../../../support/regional-preferences";

describe("MCP Tool Source JSON import", () => {
  it("selects the first named server and separates authentication from public headers", () => {
    expect(
      parseMcpJson(
        JSON.stringify({
          mcpServers: {
            Reports: {
              url: "https://example.com/sse?team=north",
              headers: { "X-Team": "north", aUThorization: "Bearer private", "X-Version": "2" },
            },
            Ignored: { command: "local" },
          },
        }),
      ),
    ).toEqual({
      name: "Reports",
      multiple: true,
      url: "https://example.com/sse?team=north",
      transport: "sse",
      authMode: "header",
      authHeaderName: "aUThorization",
      authHeaderValue: "Bearer private",
      customHeaders: { "X-Team": "north", "X-Version": "2" },
    });
  });

  it.each([
    [{ type: "sse" }, "/mcp", "sse"],
    [{ transport: "http" }, "/sse", "http"],
    [{ type: "http-streamable" }, "/sse", "http"],
    [{ transport: "streamable-http" }, "/sse", "http"],
    [{ type: "streamableHttp" }, "/sse", "http"],
    [{ transport: "streamable_http" }, "/sse", "http"],
    [{}, "/mcp?path=/sse", "http"],
    [{}, "/events/sse", "sse"],
    [{ type: "remote" }, "/events/sse", "sse"],
  ] as const)(
    "uses explicit transport or the single server's URL path for %j %s",
    (config, path, transport) => {
      const url = "https://example.com" + path;
      expect(parseMcpJson(JSON.stringify({ ...config, url }))).toMatchObject({
        url,
        transport,
        multiple: false,
        authMode: "none",
        customHeaders: {},
      });
    },
  );

  it.each([
    ["{", "invalidJson"],
    ["null", "invalidJson"],
    ['{"mcpServers":{}}', "invalidJson"],
    ['{"command":null}', "stdio"],
    ['{"type":"stdio","url":"https://example.com"}', "stdio"],
    ['{"transport":"stdio","type":"http"}', "stdio"],
    ['{"mcpServers":{"local":{"command":"node"}}}', "stdio"],
    ["{}", "invalidUrl"],
    ['{"url":"bad"}', "invalidUrl"],
    ['{"url":"ftp://example.com"}', "invalidUrl"],
    ['{"url":"https://user:secret@example.com"}', "invalidUrl"],
  ])("rejects %s with a localized error key", (text, error) => {
    expect(parseMcpJson(text)).toEqual({ error });
  });

  it.each(["X-Api-Key", "api-KEY", "ApiKey"])("protects %s in a single-server config", (key) => {
    expect(
      parseMcpJson(
        JSON.stringify({
          name: "Catalog",
          url: "http://example.com",
          headers: { [key]: "private" },
        }),
      ),
    ).toMatchObject({
      name: "Catalog",
      authMode: "header",
      authHeaderName: key,
      authHeaderValue: "private",
      customHeaders: {},
    });
  });

  it.each([
    [{ Authorization: "Bearer private", "X-API-Key": "second" }, "multipleAuth"],
    [{ "X-Team": "a", "x-team": "b" }, "invalidHeaders"],
    [{ "X-Mcp-Token": "private" }, "invalidHeaders"],
    [{ "X-Team": 42 }, "invalidHeaders"],
    [{ "X-Team": "bad\r\nvalue" }, "invalidHeaders"],
    [null, "invalidHeaders"],
  ])("rejects unsafe or ambiguous headers %j without returning their values", (headers, error) => {
    expect(parseMcpJson(JSON.stringify({ url: "https://example.com", headers }))).toEqual({
      error,
    });
  });
});

const { api, server, calls } = await vi.hoisted(() => import("../../../support/api-server"));

function renderMcp(children: ReactNode) {
  const unbind = bindTestRegionalPreferences();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en-US" messages={en} timeZone="UTC">
        <AuthzProvider
          initialAuthz={{
            userId: "viewer",
            deptId: 1,
            deptName: "HQ",
            deptPath: "1",
            isSuperAdmin: false,
            roleCodes: [],
            permissions: [PERMISSIONS.AGENT_MCP_LIST, PERMISSIONS.AGENT_MCP_UPDATE],
            dataScopes: [],
          }}
        >
          {children}
        </AuthzProvider>
      </IntlProvider>
    </QueryClientProvider>,
  );
  return unbind;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("fills Step 1 for review, identifies the first server and never submits the JSON", async ({
  onTestFinished,
}) => {
  onTestFinished(
    renderMcp(<McpServerSheet initialStep={1} options={{ permissions: [] }} onClose={vi.fn()} />),
  );
  const toggle = await screen.findByRole("button", { name: "Import from JSON" });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  const input = await screen.findByRole("textbox", { name: "MCP JSON" });
  expect(input.getAttribute("placeholder")).toContain("mcpServers");
  const agent = createAgent();
  fireEvent.input(input, { target: { value: '{"ApiKey":"temporary-key"}' } });
  expect(agent.snapshot().find((entry) => entry.label === "MCP JSON")?.value).toBe("[redacted]");
  const configText = JSON.stringify({
    mcpServers: {
      "Team Gateway": {
        url: "https://example.com/sse",
        headers: { "X-API-Key": "private", "X-Team": "north" },
      },
      Other: { url: "https://other.test" },
    },
  });
  await act(async () => {
    const result = await agent.act({
      steps: [{ ref: "MCP JSON", action: "setValue", args: [configText] }],
    });
    expect(result.ok, result.error?.message).toBe(true);
  });
  expect(input).toMatchObject({ value: configText });
  const snapshot = agent.snapshot();
  expect(snapshot.find((entry) => entry.label === "MCP JSON")?.value).toBe("[redacted]");
  expect(JSON.stringify(snapshot)).not.toContain("private");
  fireEvent.click(screen.getByRole("button", { name: "Parse & Fill" }));
  expect(await screen.findByText(/Only .*Team Gateway.* imported/)).toBeDefined();
  expect(input).toMatchObject({ value: "" });
  for (const value of [
    "Team Gateway",
    "team-gateway",
    "https://example.com/sse",
    "X-API-Key",
    "private",
    "X-Team",
    "north",
  ]) {
    expect(screen.getByDisplayValue(value)).toBeDefined();
  }
  expect(screen.getByRole("radio", { name: "SSE" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.getByDisplayValue("private").getAttribute("type")).toBe("password");
  expect(calls).toHaveLength(0);
});

const config = {
  slug: "catalog",
  name: "Catalog",
  description: null,
  url: "https://example.com/mcp",
  transport: "http",
  timeoutMs: 10000,
  authMode: "header",
  authHeaderNames: ["Authorization"],
  authHeaderName: "Authorization",
  customHeaders: { "X-Region": "north" },
  requiredPermissions: [],
  toolPolicy: [],
} satisfies ApiComponents["schemas"]["AgentMcpExport"]["servers"][number];
const gateway: AgentMcpServerItem = {
  boundAgents: [],
  ...config,
  id: 1,
  oauthConfig: null,
  hasOAuthClientSecret: false,
  resourcePolicy: [],
  promptPolicy: [],
  status: "active",
  lastTestedAt: null,
  lastTestError: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
};

it("warns on edit, blocks stdio without changes, then replaces credentials without changing the slug", async ({
  onTestFinished,
}) => {
  onTestFinished(
    renderMcp(
      <McpServerSheet
        initialStep={1}
        initialServer={gateway}
        options={{ permissions: [] }}
        onClose={vi.fn()}
      />,
    ),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Import from JSON" }));
  expect(await screen.findByText(/overwrite/i)).toBeDefined();
  const input = screen.getByRole("textbox", { name: "MCP JSON" });
  const fill = screen.getByRole("button", { name: "Parse & Fill" });
  fireEvent.input(input, { target: { value: '{"command":"node"}' } });
  fireEvent.click(fill);
  expect((await screen.findByRole("alert")).textContent).toContain("stdio");
  expect(screen.getByDisplayValue(config.url)).toBeDefined();
  fireEvent.input(input, {
    target: {
      value: JSON.stringify({
        name: "New name",
        url: "https://other.test/mcp",
        headers: { ApiKey: "replacement" },
      }),
    },
  });
  fireEvent.click(fill);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByDisplayValue("replacement")).toBeDefined();
  expect(screen.getByDisplayValue("New name")).toBeDefined();
  expect(screen.getByDisplayValue("catalog")).toBeDefined();
  expect(screen.queryByDisplayValue("north")).toBeNull();
  expect(calls).toHaveLength(0);
});

it("downloads the redacted manifest from the console without adding server list fields", async ({
  onTestFinished,
}) => {
  const manifest = { exportedAt: "2026-12-01T00:00:00Z", servers: [config] };
  server.use(
    api.get("/api/agents/mcp-servers", ({ response }) => response(200).json([gateway])),
    api.get("/api/agents/mcp-servers/options", ({ response }) =>
      response(200).json({ permissions: [] }),
    ),
    api.get("/api/agents/mcp-servers/export", ({ response }) => response(200).json(manifest)),
  );
  const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mcp");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  onTestFinished(renderMcp(<AgentMcpConsole />));
  fireEvent.click(await screen.findByRole("button", { name: "Export redacted JSON" }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(click.mock.contexts[0]).toMatchObject({ download: "mcp-servers.json" });
  const blob = objectUrl.mock.calls[0]![0] as Blob;
  expect(blob.type).toBe("application/json");
  expect(JSON.parse(await blob.text())).toEqual(manifest);
});
