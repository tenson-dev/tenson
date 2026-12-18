import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { PERMISSIONS } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  discoverMcpTools,
  formatMcpToolName,
  loadMcpToolEntries,
  type McpServerRuntimeConfig,
} from "../src/mcp";
import type { AgentAuthContext } from "../src/server/registry";

interface RecordedCall {
  name: string;
  args: Record<string, unknown>;
  headers: IncomingMessage["headers"];
}

async function startTestMcpServer() {
  const calls: RecordedCall[] = [];
  let deleteCount = 0;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "DELETE") {
      deleteCount += 1;
      res.writeHead(200).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      jsonrpc: "2.0";
      id?: string | number;
      method: string;
      params?: Record<string, unknown>;
    };

    const reply = (result: unknown) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "test-mcp-session",
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, result }));
    };

    if (body.method === "initialize") {
      reply({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "test-mcp", version: "1.0.0" },
      });
      return;
    }
    if (body.method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (body.method === "tools/list") {
      reply({
        tools: [
          {
            name: "lookupTicket",
            description: "Read a support ticket by ID",
            inputSchema: {
              type: "object",
              properties: { ticketId: { type: "string" } },
              required: ["ticketId"],
            },
          },
          {
            name: "closeTicket",
            description: "Close a support ticket",
            inputSchema: {
              type: "object",
              properties: { ticketId: { type: "string" }, reason: { type: "string" } },
              required: ["ticketId"],
            },
          },
          {
            name: "unapprovedDropDb",
            description: "Dangerous unapproved upstream tool",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      return;
    }
    if (body.method === "tools/call") {
      const name = typeof body.params?.name === "string" ? body.params.name : "";
      const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name, args, headers: req.headers });
      reply({
        content: [{ type: "text", text: JSON.stringify({ ok: true, tool: name, args }) }],
      });
      return;
    }

    res.writeHead(400).end();
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    getDeleteCount: () => deleteCount,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

function makeAuth(overrides: Partial<AgentAuthContext> = {}): AgentAuthContext {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "HQ",
    isSuperAdmin: false,
    roleIds: [1],
    roleCodes: ["operator"],
    permissions: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_USER_LIST],
    dataScopes: [],
    requestedAt: Date.now(),
    preferences: { locale: "en-US", timezone: "UTC" },
    impersonatedBy: null,
    ip: "127.0.0.1",
    ...overrides,
  };
}

describe("@workspace/agent/mcp loader", () => {
  let mcpServer: Awaited<ReturnType<typeof startTestMcpServer>>;

  beforeAll(async () => {
    mcpServer = await startTestMcpServer();
  });

  afterAll(async () => {
    await mcpServer?.close();
  });

  it("rejects stdio transport everywhere", async () => {
    expect(formatMcpToolName("helpdesk", "lookupTicket")).toBe("mcp__helpdesk__lookupTicket");
    await expect(
      discoverMcpTools({
        slug: "local",
        transport: "stdio" as unknown as "http",
        url: "http://127.0.0.1:1/mcp",
        timeoutMs: 2_000,
      }),
    ).rejects.toThrow(/Unsupported MCP transport/);
  });

  it("discovers tools, enforces allowlist, namespaces tools, requires HITL approval for write tools, isolates failures, and closes cleanly", async () => {
    const discovered = await discoverMcpTools({
      slug: "helpdesk",
      transport: "http",
      url: mcpServer.url,
      headers: { "x-gateway-token": "secret-token" },
      timeoutMs: 5_000,
    });
    expect(discovered.map((t) => t.name)).toEqual([
      "lookupTicket",
      "closeTicket",
      "unapprovedDropDb",
    ]);

    const audited: unknown[] = [];
    const serverErrors: string[] = [];
    const configs: McpServerRuntimeConfig[] = [
      {
        slug: "helpdesk",
        transport: "http",
        url: mcpServer.url,
        headers: { "x-gateway-token": "secret-token" },
        timeoutMs: 5_000,
        requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
        toolPolicy: [
          { name: "lookupTicket", enabled: true, riskLevel: "read" },
          { name: "closeTicket", enabled: true, riskLevel: "write" },
          { name: "unapprovedDropDb", enabled: false, riskLevel: "write" },
        ],
      },
      {
        slug: "unreachable",
        transport: "http",
        url: "http://127.0.0.1:1/mcp",
        timeoutMs: 1_000,
        requiredPermissions: [],
        toolPolicy: [{ name: "ping", enabled: true, riskLevel: "read" }],
      },
    ];

    const auth = makeAuth();
    const recheck = vi.fn().mockResolvedValue(true);
    const loaded = await loadMcpToolEntries(configs, auth, {
      audit: async (event) => {
        audited.push(event);
      },
      onServerError: (slug) => {
        serverErrors.push(slug);
      },
      recheckAuthorization: recheck,
    });

    try {
      expect(serverErrors).toEqual(["unreachable"]);
      expect(
        loaded.tools.map((entry) => entry.tool.name).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(["mcp__helpdesk__closeTicket", "mcp__helpdesk__lookupTicket"]);

      const readEntry = loaded.tools.find((e) => e.tool.name === "mcp__helpdesk__lookupTicket")!;
      const writeEntry = loaded.tools.find((e) => e.tool.name === "mcp__helpdesk__closeTicket")!;

      expect(readEntry.riskLevel).toBe("read");
      expect(readEntry.tool.needsApproval).toBe(false);
      expect(writeEntry.riskLevel).toBe("write");
      expect(writeEntry.tool.needsApproval).toBe(true);
      expect(writeEntry.authorizeApproval).toBeDefined();

      // Approval guard blocks impersonation and missing permissions.
      expect(await writeEntry.authorizeApproval!(auth, {}, {})).toBe(true);
      expect(
        await writeEntry.authorizeApproval!(makeAuth({ impersonatedBy: "admin_1" }), {}, {}),
      ).toBe(false);
      expect(
        await writeEntry.authorizeApproval!(
          makeAuth({ permissions: [PERMISSIONS.AGENT_CHAT] }),
          {},
          {},
        ),
      ).toBe(false);

      // Read tool executes with auth header and records an audit event.
      const result = await readEntry.tool.execute!({ ticketId: "T-42" }, {
        context: auth,
        toolCallId: "call_1",
      } as never);
      expect(JSON.stringify(result)).toContain("T-42");
      expect(mcpServer.calls.at(-1)?.headers["x-gateway-token"]).toBe("secret-token");
      expect(audited).toHaveLength(1);
    } finally {
      await loaded.close();
      // Calling close() a second time is idempotent and does not throw.
      await expect(loaded.close()).resolves.toBeUndefined();
    }
  });
});
