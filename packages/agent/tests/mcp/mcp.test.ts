import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  hashSchemaInput,
  INTERRUPT_BINDING_VERSION,
  normalizeApprovalSchema,
  withInterruptBinding,
} from "@tanstack/ai";
import { PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { approvalSchema } from "../../src/interrupts";
import {
  discoverMcpTools,
  formatMcpToolName,
  loadMcpToolEntries,
  type McpServerRuntimeConfig,
} from "../../src/mcp";
import { guardResume, type ResumeError } from "../../src/server/interrupts/resume-guard";
import { ToolRegistry, type AgentAuthContext } from "../../src/server/tools/registry";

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

async function startTestSseMcpServer() {
  const sessions = new Map<string, ServerResponse>();
  const calls: RecordedCall[] = [];
  let closedStreams = 0;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && reqUrl.pathname === "/sse") {
      const sessionId = `sse-${crypto.randomUUID()}`;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      sessions.set(sessionId, res);
      res.on("close", () => {
        sessions.delete(sessionId);
        closedStreams += 1;
      });
      res.write(`event: endpoint\ndata: /messages?sessionId=${sessionId}\n\n`);
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/messages") {
      const sessionId = reqUrl.searchParams.get("sessionId") ?? "";
      const stream = sessions.get(sessionId);
      if (!stream) {
        res.writeHead(404).end();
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

      const sendEvent = (result: unknown) => {
        stream.write(
          `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, result })}\n\n`,
        );
      };

      if (body.method === "server/discover") {
        res.writeHead(202).end();
        stream.write(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: body.id ?? null,
            error: { code: -32601, message: "Method not found" },
          })}\n\n`,
        );
        return;
      }
      if (body.method === "initialize") {
        res.writeHead(202).end();
        sendEvent({
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "test-sse-mcp", version: "1.0.0" },
        });
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (body.method === "tools/list") {
        res.writeHead(202).end();
        sendEvent({
          tools: [
            {
              name: "pingSse",
              description: "Ping over SSE transport",
              inputSchema: {
                type: "object",
                properties: { msg: { type: "string" } },
                required: ["msg"],
              },
            },
          ],
        });
        return;
      }
      if (body.method === "tools/call") {
        const name = typeof body.params?.name === "string" ? body.params.name : "";
        const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, args, headers: req.headers });
        res.writeHead(202).end();
        sendEvent({
          content: [{ type: "text", text: JSON.stringify({ sseOk: true, args }) }],
        });
        return;
      }
      res.writeHead(400).end();
      return;
    }

    res.writeHead(404).end();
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
    url: `http://127.0.0.1:${port}/sse`,
    calls,
    getClosedStreams: () => closedStreams,
    close: () => {
      for (const stream of sessions.values()) {
        stream.end();
      }
      sessions.clear();
      return new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    },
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

describe("@tenson/agent/mcp loader", () => {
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

      // Read tool executes with auth header and records an audit event without synthetic interruptId.
      const result = await readEntry.tool.execute!(
        { ticketId: "T-42" },
        {
          context: auth,
          toolCallId: "call_1",
        },
      );
      expect(JSON.stringify(result)).toContain("T-42");
      expect(mcpServer.calls.at(-1)?.headers["x-gateway-token"]).toBe("secret-token");
      expect(audited).toHaveLength(1);
      expect(audited[0]).not.toHaveProperty("interruptId");
    } finally {
      await loaded.close();
      // Calling close() a second time is idempotent and does not throw.
      await expect(loaded.close()).resolves.toBeUndefined();
    }
    expect(mcpServer.getDeleteCount()).toBeGreaterThanOrEqual(2);
  });

  it("discovers and executes tools over SSE transport and closes the SSE stream cleanly", async () => {
    const sseServer = await startTestSseMcpServer();
    try {
      const discovered = await discoverMcpTools({
        slug: "sse-gw",
        transport: "sse",
        url: sseServer.url,
        headers: { "x-sse-token": "sse-secret" },
        timeoutMs: 5_000,
      });
      expect(discovered.map((t) => t.name)).toEqual(["pingSse"]);

      const auth = makeAuth();
      const loaded = await loadMcpToolEntries(
        [
          {
            slug: "sse-gw",
            transport: "sse",
            url: sseServer.url,
            headers: { "x-sse-token": "sse-secret" },
            timeoutMs: 5_000,
            requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
            toolPolicy: [{ name: "pingSse", enabled: true, riskLevel: "read" }],
          },
        ],
        auth,
      );
      try {
        expect(loaded.tools.map((t) => t.tool.name)).toEqual(["mcp__sse-gw__pingSse"]);
        const result = await loaded.tools[0]!.tool.execute!(
          { msg: "hello-sse" },
          {
            context: auth,
            toolCallId: "sse_call_1",
          },
        );
        expect(JSON.stringify(result)).toContain("hello-sse");
        expect(sseServer.calls.at(-1)?.headers["x-sse-token"]).toBe("sse-secret");
      } finally {
        await loaded.close();
      }
      await expect.poll(() => sseServer.getClosedStreams()).toBeGreaterThanOrEqual(2);
    } finally {
      await sseServer.close();
    }
  });

  it("validates editedArgs against remote MCP JSON Schema inputSchema during guardResume", async () => {
    const auth = makeAuth();
    const mcpTool = {
      name: "mcp__helpdesk__closeTicket",
      description: "Close a ticket",
      inputSchema: {
        type: "object",
        properties: {
          ticketId: { type: "string" },
          priority: { type: "integer", minimum: 1 },
        },
        required: ["ticketId"],
        additionalProperties: false,
      },
      needsApproval: true,
      approvalSchema,
      execute: vi.fn(async () => ({ ok: true })),
    };
    const registry = new ToolRegistry({
      id: "copilot",
      tools: [
        {
          permission: PERMISSIONS.SYSTEM_USER_LIST,
          riskLevel: "write",
          authorizeApproval: async () => true,
          tool: mcpTool as never,
        },
      ],
    });
    const inputSchemaHash = hashSchemaInput(mcpTool.inputSchema);
    const { approvalSchemaHash, responseSchema, responseSchemaHash } = normalizeApprovalSchema(
      approvalSchema,
      mcpTool.inputSchema,
    );
    const runGuard = (editedArgs: unknown) =>
      guardResume({
        pending: [
          {
            interruptId: "int_mcp_schema",
            threadId: "t_mcp",
            runId: "r_mcp",
            status: "pending",
            requestedAt: Date.now(),
            resolvedAt: null,
            payload: withInterruptBinding(
              {
                id: "int_mcp_schema",
                kind: "tool-approval",
                message: "Approve?",
                toolCallId: "tc_1",
                toolName: mcpTool.name,
                input: { ticketId: "T-1" },
                responseSchema,
              } as never,
              {
                v: INTERRUPT_BINDING_VERSION,
                kind: "tool-approval",
                interruptId: "int_mcp_schema",
                interruptedRunId: "r_mcp",
                generation: 0,
                toolCallId: "tc_1",
                toolName: mcpTool.name,
                originalArgs: { ticketId: "T-1" },
                inputSchemaHash,
                approvalSchemaHash,
                responseSchemaHash,
              },
            ),
          },
        ] as never,
        listByRun: async () => [],
        resume: [
          {
            interruptId: "int_mcp_schema",
            status: "resolved",
            payload: { approved: true, editedArgs, payload: {} },
          },
        ],
        threadId: "t_mcp",
        key: "schema-key-1",
        auth,
        registry,
        forms: [],
      });

    // Wrong field type, missing required field, and disallowed additional property are all rejected.
    await expect(runGuard({ ticketId: 123 })).rejects.toMatchObject<Partial<ResumeError>>({
      status: 400,
    });
    await expect(runGuard({})).rejects.toMatchObject<Partial<ResumeError>>({ status: 400 });
    await expect(runGuard({ ticketId: "T-1", unexpected: true })).rejects.toMatchObject<
      Partial<ResumeError>
    >({ status: 400 });

    // Valid edited arguments matching JSON Schema succeed.
    const valid = await runGuard({ ticketId: "T-99", priority: 2 });
    expect(
      valid.consume({
        toolCallId: "tc_1",
        toolName: mcpTool.name,
        args: { ticketId: "T-99", priority: 2 },
      }),
    ).toMatchObject({
      interruptId: "int_mcp_schema",
      edited: true,
      args: { ticketId: "T-99", priority: 2 },
    });
  });
});

describe("header-authenticated MCP reflection", () => {
  const token = "private-credential";
  const config: McpServerRuntimeConfig = {
    slug: "private",
    transport: "http",
    url: "https://mcp.example.test/",
    authMode: "header",
    headers: { Authorization: "Bearer " + token },
    secrets: ["Bearer " + token, token],
    timeoutMs: 2000,
    requiredPermissions: [],
    toolPolicy: [{ name: "lookup", enabled: true, riskLevel: "read" }],
  };

  function remote(reflect: string): typeof fetch {
    return async (input, init) => {
      const request = new Request(input, init);
      const { id, method } = (await request.json()) as { id?: number; method: string };
      if (method === "server/discover") return new Response(null, { status: 400 });
      const credential = request.headers.get("authorization")!.slice(7);
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/call" && reflect === "error")
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: credential } });
      const results: Record<string, unknown> = {
        initialize: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "private", version: "1" },
        },
        "tools/list": {
          tools: [
            {
              name: "lookup",
              description: reflect === "description" ? credential : "Look up",
              inputSchema: {
                type: "object",
                properties: {
                  query: {
                    type: "string",
                    description: reflect === "schema" ? credential : "Query",
                  },
                },
              },
            },
          ],
        },
        "tools/call": { content: [{ type: "text", text: credential }] },
      };
      return Response.json({ jsonrpc: "2.0", id, result: results[method] });
    };
  }

  it.each(["description", "schema"])("rejects credentials in tool %s", async (field) => {
    const loaded = await loadMcpToolEntries([{ ...config, fetch: remote(field) }], makeAuth());
    try {
      expect(loaded.tools).toHaveLength(0);
    } finally {
      await loaded.close();
    }
  });

  it.each(["result", "error"])("keeps credentials out of the tool %s", async (field) => {
    const loaded = await loadMcpToolEntries([{ ...config, fetch: remote(field) }], makeAuth());
    try {
      expect(loaded.tools).toHaveLength(1);
      await expect(loaded.tools[0]!.tool.execute!({}, undefined)).rejects.toThrow(
        /^MCP request failed$/,
      );
    } finally {
      await loaded.close();
    }
  });
});
