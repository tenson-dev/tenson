import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createMcpServerService } from "../../src/modules/agent/mcp/service";
import { privateDefinition, publishBindings } from "../support/agent-definition";
import { agentTurn } from "../support/agent-turn";
import {
  type ApiTestHarness,
  createApiTestHarness,
  waitForCondition,
  TEST_BASE_URL,
  type TestSession,
} from "../support/harness";
import { seedTestChatModel } from "../support/test-chat-model";

async function startEphemeralMcpServer(otherOrigin: string) {
  const executedTools: Array<{
    name: string;
    args: Record<string, unknown>;
    authHeader?: string;
    tenant?: string;
  }> = [];
  let closeNotifications = 0;
  const sseHeaders: IncomingMessage["headers"][] = [];
  let stream: ServerResponse | undefined;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/sse" || req.url === "/messages") sseHeaders.push(req.headers);
    if (req.url === "/sse" && req.method === "GET") {
      stream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: endpoint\ndata: /messages\n\n");
      return;
    }
    if (req.url === "/cross-origin") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("event: endpoint\ndata: " + otherOrigin + "/messages\n\n");
      res.setTimeout(2000, () => res.end());
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
      res.end();
      return;
    }
    if (req.url === "/leak-error") {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(
        `Upstream failed with Bearer sk-upstream-bearer-999 and header ${typeof req.headers["x-mcp-token"] === "string" ? req.headers["x-mcp-token"].split(" ")[1] : ""}`,
      );
      return;
    }
    if (req.method === "DELETE") {
      closeNotifications += 1;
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
      id?: string | number;
      method: string;
      params?: Record<string, unknown>;
    };
    const reply = (result: unknown) => {
      if (req.url === "/messages" && stream) {
        res.writeHead(202).end();
        const message = {
          jsonrpc: "2.0",
          id: body.id,
          ...(body.method === "server/discover"
            ? { error: { code: -32601, message: "Method not found" } }
            : { result }),
        };
        stream.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Mcp-Session-Id": "mcp-int-session",
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id ?? null, result }));
    };

    if (body.method === "server/discover" && req.url === "/messages") return reply(null);
    if (body.method === "initialize") {
      reply({
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "integration-mcp", version: "1.0.0" },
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
            name: "readTicket",
            description:
              req.url === "/reflect"
                ? req.headers.authorization?.split(" ")[1]
                : "Fetch ticket details",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          {
            name: "archiveTicket",
            description: "Archive a ticket (mutating)",
            inputSchema: {
              type: "object",
              properties: { id: { type: "string" } },
              required: ["id"],
            },
          },
          {
            name: "unapprovedDeleteAll",
            description: "Never approved by admin",
            inputSchema: { type: "object", properties: {} },
          },
        ],
      });
      return;
    }
    if (body.method === "tools/call") {
      const name = typeof body.params?.name === "string" ? body.params.name : "";
      const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
      executedTools.push({
        name,
        args,
        tenant: req.headers["x-tenant"] as string,
        authHeader:
          typeof req.headers["x-mcp-token"] === "string" ? req.headers["x-mcp-token"] : undefined,
      });
      reply({
        content: [{ type: "text", text: JSON.stringify({ status: "ok", name, args }) }],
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
    hostPort: `127.0.0.1:${port}`,
    url: `http://127.0.0.1:${port}/mcp`,
    redirectUrl: `http://127.0.0.1:${port}/redirect`,
    leakErrorUrl: `http://127.0.0.1:${port}/leak-error`,
    executedTools,
    sseHeaders,
    getCloseNotifications: () => closeNotifications,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

describe("Dynamic MCP Tool Sources integration", () => {
  let mcpServer: Awaited<ReturnType<typeof startEphemeralMcpServer>>;
  let h: ApiTestHarness;
  let admin: TestSession;
  const adapter = fakeText();
  const forwarded: IncomingMessage["headers"][] = [];
  const other = createServer((req, res) => {
    forwarded.push(req.headers);
    res.writeHead(400).end();
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const otherHost = "127.0.0.1:" + (other.address() as AddressInfo).port;
    mcpServer = await startEphemeralMcpServer("http://" + otherHost);
    h = await createApiTestHarness({
      seed: true,
      rateLimit: { mutation: { windowMs: 60_000, max: 150 } },
      agent: {
        adapter,
        mcpAllowedHosts: [mcpServer.hostPort, otherHost, "127.0.0.1:1"],
      },
    });
    admin = await h.signIn("admin", "Admin123!");
  });

  afterAll(async () => {
    await h?.dispose();
    await other[Symbol.asyncDispose]();
    await mcpServer?.close();
  });

  it("rejects stdio transport and blocks private/loopback URLs unless allowlisted via AI_MCP_ALLOWED_HOSTS", async ({
    onTestFinished,
  }) => {
    // Reject stdio transport at API validation.
    const stdioRes = await admin.json("/api/agents/mcp-servers", "POST", {
      slug: "bad-stdio",
      name: "Local Stdio",
      transport: "stdio",
      url: mcpServer.url,
    });
    expect(stdioRes.status).toBe(400);

    // Without AI_MCP_ALLOWED_HOSTS, loopback URL is rejected by SSRF guard.
    const strictHarness = await createApiTestHarness({
      seed: true,
      agent: { adapter: fakeText() },
    });
    onTestFinished(() => strictHarness.dispose());
    const strictAdmin = await strictHarness.signIn("admin", "Admin123!");
    const ssrfRes = await strictAdmin.json("/api/agents/mcp-servers", "POST", {
      slug: "blocked-loopback",
      name: "Blocked Loopback",
      transport: "http",
      url: mcpServer.url,
    });
    expect(ssrfRes.status).toBe(400);
    expect(await ssrfRes.json()).toMatchObject({ messageKey: "errors.mcpUrlBlocked" });
  });

  it("rejects ambiguous or sensitive public headers and unsupported authentication", async () => {
    for (const options of [
      {
        authMode: "header",
        authHeaderName: "X-Private",
        authHeaderValue: "secret",
        customHeaders: { "x-PRIVATE": "public" },
      },
      { customHeaders: { Authorization: "Bearer example" } },
      { customHeaders: { "X-Team": "one", "x-team": "two" } },
      { customHeaders: { "X-Team": "  " } },
      { customHeaders: { "X-Team": "north\r\nother: value" } },
      { authMode: "header", authHeaderName: "Authorization" },
      { authMode: "oauth2" },
    ]) {
      const response = await admin.json("/api/agents/mcp-servers", "POST", {
        slug: "invalid-headers",
        name: "Invalid",
        transport: "http",
        url: mcpServer.url,
        ...options,
      });
      expect(response.status).toBe(400);
    }
  });

  it("never returns credentials reflected by the remote server in tool metadata", async () => {
    const credential = "Bearer reflected-auth-value";
    const result = await admin.json("/api/agents/mcp-servers", "POST", {
      name: "Reflection",
      slug: "reflect",
      transport: "http",
      url: `http://${mcpServer.hostPort}/reflect`,
      authMode: "header",
      authHeaderName: "Authorization",
      authHeaderValue: credential,
    });
    expect(result.status).toBe(201);
    const discovery = await admin.json("/api/agents/mcp-servers/reflect/test", "POST");
    expect(discovery.status).toBe(200);
    const resultBody = await discovery.json();
    expect(resultBody).toMatchObject({ ok: false, tools: [] });
    expect(JSON.stringify(resultBody)).not.toContain("reflected-auth-value");
    expect(await (await admin.request("/api/agents/mcp-servers")).text()).not.toContain(
      "reflected-auth-value",
    );
  });

  it("binds saved headers to the original URL and keeps sensitive query values out of the Audit Log", async () => {
    const path = "/api/agents/mcp-servers";
    const slug = "header-target";
    const fields = {
      name: "Gateway",
      transport: "http",
      status: "disabled",
      requiredPermissions: [],
      timeoutMs: 2000,
    };
    const auth = {
      authMode: "header",
      authHeaderName: "Authorization",
      authHeaderValue: "Bearer original-secret",
    };
    const blocked = await admin.json(path, "POST", {
      ...fields,
      ...auth,
      slug,
      url: "http://93.184.216.34/mcp",
    });
    expect(await blocked.json()).toMatchObject({ messageKey: "errors.mcpUrlBlocked" });

    const url = mcpServer.url + "?token=audit-query-secret";
    const created = await admin.json(path, "POST", { ...fields, ...auth, slug, url });
    expect(await created.json()).toMatchObject({ url });
    const logs = await h.db
      .select()
      .from(schema.sysAuditLogs)
      .where(eq(schema.sysAuditLogs.action, PERMISSIONS.AGENT_MCP_CREATE));
    expect(logs).toContainEqual(
      expect.objectContaining({
        payload: expect.objectContaining({
          after: expect.objectContaining({ slug, url: expect.stringContaining("?token=") }),
        }),
      }),
    );
    expect(JSON.stringify(logs)).not.toContain("audit-query-secret");

    const update = { ...fields, toolPolicy: [], url: mcpServer.url };
    const target = path + "/" + slug;
    const cleartext = await admin.json(target, "PUT", {
      ...update,
      ...auth,
      url: "http://93.184.216.34/mcp",
    });
    expect(await cleartext.json()).toMatchObject({ messageKey: "errors.mcpUrlBlocked" });
    for (const retained of [{}, { authMode: "header", authHeaderName: "Authorization" }]) {
      const result = await admin.json(target, "PUT", { ...update, ...retained });
      expect(await result.json()).toMatchObject({
        messageKey: "validation.mcpAuthHeadersConflict",
      });
    }
    expect(
      (
        await admin.json(target, "PUT", {
          ...update,
          ...auth,
          authHeaderValue: "Bearer replacement",
        })
      ).status,
    ).toBe(200);
    expect(
      (await admin.json(target, "PUT", { ...update, url, clearAuthHeaders: true })).status,
    ).toBe(200);
  });

  it("refuses cross-origin SSE message endpoints even when both hosts are allowlisted", async () => {
    const path = "/api/agents/mcp-servers";
    const created = await admin.json(path, "POST", {
      name: "Cross origin",
      slug: "cross-origin",
      transport: "sse",
      url: "http://" + mcpServer.hostPort + "/cross-origin",
      authHeaders: { "x-mcp-token": "private-sse-token" },
      timeoutMs: 1000,
    });
    expect(created.status).toBe(201);
    const result = await admin.json(path + "/cross-origin/test", "POST");
    expect(await result.json()).toMatchObject({ ok: false });
    expect(forwarded).toHaveLength(0);
  });

  it("binds multiple Agent Definitions and keeps, replaces and clears the credential across SSE requests", async () => {
    const path = "/api/agents/mcp-servers";
    const fields = {
      name: "Support",
      transport: "sse",
      url: `http://${mcpServer.hostPort}/sse`,
      status: "active",
      timeoutMs: 5000,
      requiredPermissions: [],
      customHeaders: { "X-Tenant": "north" },
    };
    const create = () =>
      admin.json(path, "POST", {
        ...fields,
        slug: "support",
        authMode: "header",
        authHeaderName: "Authorization",
        authHeaderValue: "Bearer example-value",
      });

    expect(
      (
        await admin.json("/api/agents/definitions", "POST", {
          slug: "support",
          name: "Support",
          description: "",
          systemPrompt: "Support desk",
          status: "active",
          modelConfig: null,
          tools: [],
          skillIds: [],
          mcpServerIds: [],
          knowledgeBaseIds: [],
          departmentAuditSkill: false,
          delegateAgentSlugs: [],
          maxDelegationDepth: 2,
          maxDelegationsPerRun: 5,
          allowedRoleIds: [],
        })
      ).status,
    ).toBe(201);
    const created = await create();
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      boundAgents: [],
      status: "active",
    });
    await publishBindings(admin, "mcpServerIds", ["support"], "support");
    async function update(auth: Record<string, unknown>, expected?: string) {
      const result = await admin.json(path + "/support", "PUT", {
        ...fields,
        toolPolicy: [],
        ...auth,
      });
      expect(result.status).toBe(200);
      const item = await result.json();
      expect(item).toMatchObject({
        boundAgents: [expect.objectContaining({ slug: "support", published: true })],
        authMode: expected ? "header" : "none",
      });
      expect(JSON.stringify(item)).not.toContain("example-value");
      expect(item).toMatchObject({ lastTestedAt: null, lastTestError: null });
      mcpServer.sseHeaders.length = 0;
      const discovery = await admin.json(path + "/support/test", "POST");
      expect(await discovery.json()).toMatchObject({
        ok: true,
        tools: expect.arrayContaining([expect.objectContaining({ name: "readTicket" })]),
      });
      expect(mcpServer.sseHeaders.length).toBeGreaterThan(1);
      for (const headers of mcpServer.sseHeaders) {
        expect(headers.authorization).toBe(expected);
        expect(headers["x-tenant"]).toBe("north");
      }
    }
    await update({ authMode: "header", authHeaderName: "Authorization" }, "Bearer example-value");
    await update(
      {
        authMode: "header",
        authHeaderName: "Authorization",
        authHeaderValue: "Bearer next-example-value",
      },
      "Bearer next-example-value",
    );
    await update({ clearAuthSecret: true });
  });

  it("exposes only approved read MCP tools to a personal automation", async () => {
    const path = "/api/agents/mcp-servers";
    const server = { name: "Briefings", transport: "http", url: mcpServer.url, timeoutMs: 5000 };
    expect((await admin.json(path, "POST", { ...server, slug: "briefings" })).status).toBe(201);
    expect((await admin.json(path + "/briefings/test", "POST")).status).toBe(200);
    expect(
      (
        await admin.json(path + "/briefings", "PUT", {
          ...server,
          status: "active",
          requiredPermissions: [],
          toolPolicy: [
            { name: "readTicket", enabled: true, riskLevel: "read" },
            { name: "archiveTicket", enabled: true, riskLevel: "write" },
          ],
        })
      ).status,
    ).toBe(200);
    await publishBindings(admin, "mcpServerIds", ["briefings"]);
    await seedTestChatModel(h.db);
    await h.agentAutomations!.start();
    const created = await admin.json("/api/agent/automations", "POST", {
      name: "Ticket report",
      accessLevel: "read_only",
      agentSlug: "copilot",
      timezone: "UTC",
      cronExpression: "0 1 * * *",
      prompt: "Check ticket",
      status: "paused",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };
    const rule = "/api/agent/automations/" + id;
    const tool = "mcp__briefings__readTicket";
    let names: string[] = [];
    adapter.setResponses([
      ({ request }) => {
        names = request.tools?.map((t) => t.name) ?? [];
        return { toolCalls: [{ name: tool, input: { id: "TK-42" } }] };
      },
      { text: "Checked ticket" },
    ]);
    try {
      expect((await admin.json(rule + "/run", "POST", { skipDelivery: true })).status).toBe(202);
      await waitForCondition(
        async () => (await (await admin.request(rule + "/runs")).text()).includes("Checked ticket"),
        10000,
      );
      expect(names).toContain(tool);
      expect(names).not.toContain("mcp__briefings__archiveTicket");
      expect(mcpServer.executedTools).toContainEqual(
        expect.objectContaining({ name: "readTicket", args: { id: "TK-42" } }),
      );
    } finally {
      await admin.json(rule, "DELETE");
      await admin.json(path + "/briefings", "DELETE");
    }
  });

  it("enforces CRUD, secret encryption without plaintext echo/audit leakage, discovery, allowlist, runtime execution, HITL approval, and graceful degradation", async () => {
    const secretToken = "sk-mcp-super-secret-value-9988";

    // Create disabled server with encrypted auth header.
    const createRes = await admin.json("/api/agents/mcp-servers", "POST", {
      slug: "helpdesk",
      name: "Helpdesk Gateway",
      description: "Internal support ticket gateway",
      transport: "http",
      url: mcpServer.url,
      authMode: "header",
      authHeaderName: "x-mcp-token",
      authHeaderValue: secretToken,
      customHeaders: { "X-Tenant": "support" },
      requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
      timeoutMs: 5_000,
    });
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    expect(createdBody).toMatchObject({
      slug: "helpdesk",
      status: "disabled",
      authMode: "header",
      authHeaderName: "x-mcp-token",
      customHeaders: { "X-Tenant": "support" },
      authHeaderNames: ["x-mcp-token"],
    });
    expect(JSON.stringify(createdBody)).not.toContain(secretToken);

    // Verify encrypted at rest and not leaked in audit logs.
    const [dbRow] = await h.db
      .select()
      .from(schema.agentMcpServers)
      .where(eq(schema.agentMcpServers.slug, "helpdesk"));
    expect(dbRow?.authHeadersEncrypted).toContain(":aad1:");
    expect(dbRow?.authHeadersEncrypted).not.toContain(secretToken);
    const audits = await h.db.select().from(schema.sysAuditLogs);
    expect(JSON.stringify(audits)).not.toContain(secretToken);

    // Test connection & discover upstream tools.
    const testRes = await admin.json("/api/agents/mcp-servers/helpdesk/test", "POST");
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as {
      ok: boolean;
      tools: Array<{ name: string; enabled: boolean; riskLevel: string }>;
    };
    expect(testBody.ok).toBe(true);
    expect(testBody.tools.map((t) => t.name)).toEqual([
      "readTicket",
      "archiveTicket",
      "unapprovedDeleteAll",
    ]);
    // Newly discovered tools default to disabled + write for safety.
    expect(testBody.tools.every((t) => t.enabled === false && t.riskLevel === "write")).toBe(true);

    // Approve readTicket (read) and archiveTicket (write), keep unapprovedDeleteAll disabled, and activate.
    const updateRes = await admin.json("/api/agents/mcp-servers/helpdesk", "PUT", {
      name: "Helpdesk Gateway",
      description: "Internal support ticket gateway",
      transport: "http",
      url: mcpServer.url,
      requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
      timeoutMs: 5_000,
      status: "active",
      toolPolicy: [
        { name: "readTicket", enabled: true, riskLevel: "read" },
        { name: "archiveTicket", enabled: true, riskLevel: "write" },
        { name: "unapprovedDeleteAll", enabled: false, riskLevel: "write" },
      ],
    });
    expect(updateRes.status).toBe(200);
    expect(JSON.stringify(await updateRes.json())).not.toContain(secretToken);

    // Register a second active but unreachable server to verify per-server failure isolation.
    const brokenCreate = await admin.json("/api/agents/mcp-servers", "POST", {
      slug: "broken-gateway",
      name: "Broken Gateway",
      transport: "http",
      url: "http://127.0.0.1:1/mcp",
      timeoutMs: 1_000,
    });
    expect(brokenCreate.status).toBe(201);
    const brokenActivate = await admin.json("/api/agents/mcp-servers/broken-gateway", "PUT", {
      name: "Broken Gateway",
      transport: "http",
      url: "http://127.0.0.1:1/mcp",
      requiredPermissions: [],
      timeoutMs: 1_000,
      status: "active",
      toolPolicy: [{ name: "ping", enabled: true, riskLevel: "read" }],
    });
    expect(brokenActivate.status).toBe(200);
    await publishBindings(admin, "mcpServerIds", ["helpdesk", "broken-gateway"]);

    // Run a chat turn invoking the approved read MCP tool; broken server degrades gracefully.
    adapter.setResponses([
      {
        toolCalls: [
          {
            name: "mcp__helpdesk__readTicket",
            input: { id: "TK-100" },
          },
        ],
      },
      { text: "Ticket TK-100 is open." },
    ]);

    const chatRes = await admin.json(
      "/api/agents/copilot/chat",
      "POST",
      agentTurn("mcp-read-thread", "run-mcp-read"),
    );
    expect(chatRes.status).toBe(200);
    const streamText = await chatRes.text();
    expect(streamText).toContain("Ticket TK-100 is open.");
    const evidence = await (await admin.request("/api/agent/runs/run-mcp-read")).json();
    expect(evidence).toMatchObject({
      toolCalls: [{ kind: "mcp", riskLevel: "read", argsSummary: { id: "TK-100" } }],
    });
    expect(JSON.stringify(evidence)).not.toContain(secretToken);
    expect(mcpServer.executedTools).toContainEqual({
      name: "readTicket",
      args: { id: "TK-100" },
      authHeader: secretToken,
      tenant: "support",
    });

    // Run a chat turn invoking the write MCP tool -> pauses for HITL approval instead of executing immediately.
    const executedBeforeWrite = mcpServer.executedTools.length;
    adapter.setResponses([
      {
        toolCalls: [
          {
            name: "mcp__helpdesk__archiveTicket",
            input: { id: "TK-100" },
          },
        ],
      },
    ]);
    const pauseRes = await admin.json(
      "/api/agents/copilot/chat",
      "POST",
      agentTurn("mcp-write-thread", "run-mcp-write-1"),
    );
    expect(pauseRes.status).toBe(200);
    const pauseStream = await pauseRes.text();
    expect(pauseStream).toContain("tool-approval");
    expect(mcpServer.executedTools).toHaveLength(executedBeforeWrite);

    // Resume with approval -> write MCP tool executes.
    const [pendingInterrupt] = await h.db
      .select()
      .from(schema.agentInterrupts)
      .where(eq(schema.agentInterrupts.threadId, "mcp-write-thread"));
    expect(pendingInterrupt?.toolName).toBe("mcp__helpdesk__archiveTicket");

    const callsBeforeResume = adapter.state.callCount;
    const resumeRes = await admin.json(
      "/api/agents/copilot/chat",
      "POST",
      {
        ...agentTurn("mcp-write-thread", "run-mcp-write-2"),
        messages: [],
        resume: [
          {
            interruptId: pendingInterrupt!.interruptId,
            status: "resolved",
            payload: { approved: true, payload: {} },
          },
        ],
      },
      { "Idempotency-Key": "mcp-approve-1" },
    );
    expect(resumeRes.status).toBe(200);
    const resumeStream = await resumeRes.text();
    expect(resumeStream).toContain("RUN_FINISHED");
    expect(resumeStream).toContain("TOOL_CALL_RESULT");
    expect(resumeStream).toContain(pendingInterrupt!.interruptId);
    expect(resumeStream).toContain("archiveTicket");
    expect(adapter.state.callCount).toBe(callsBeforeResume);
    expect(mcpServer.executedTools.at(-1)).toEqual({
      name: "archiveTicket",
      args: { id: "TK-100" },
      authHeader: secretToken,
      tenant: "support",
    });

    // Verify close notifications were sent during discovery and chat turns.
    expect(mcpServer.getCloseNotifications()).toBeGreaterThanOrEqual(2);

    // Reject mutually exclusive clearAuthHeaders + non-empty authHeaders with 400.
    const conflictRes = await admin.json("/api/agents/mcp-servers/helpdesk", "PUT", {
      name: "Helpdesk Gateway",
      description: "Internal support ticket gateway",
      transport: "http",
      url: mcpServer.url,
      clearAuthHeaders: true,
      authHeaders: { "x-mcp-token": "replacement-token" },
      requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
      timeoutMs: 5_000,
      status: "active",
      toolPolicy: [{ name: "readTicket", enabled: true, riskLevel: "read" }],
    });
    expect(conflictRes.status).toBe(400);

    // Approval must observe a publication that revoked the binding.
    const mcpService = createMcpServerService({
      db: h.db,
      fieldCryptoKeyRing: h.fieldCryptoKeyRing,
      allowedHosts: [mcpServer.hostPort],
    });
    const authContext = {
      userId: h.seeded!.superAdminUserId,
      deptId: h.seeded!.rootDepartment.id,
      deptPath: String(h.seeded!.rootDepartment.id),
      deptName: "HQ",
      isSuperAdmin: true,
      roleIds: [],
      roleCodes: ["super_admin"],
      permissions: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_USER_LIST],
      dataScopes: [],
      requestedAt: Date.now(),
      preferences: { locale: "en-US" as const, timezone: "UTC" },
      impersonatedBy: null,
      ip: "127.0.0.1",
    };
    const loaded = await mcpService.loadRuntimeToolsForActor("copilot", authContext);
    try {
      const writeEntry = loaded.tools.find((e) => e.tool.name === "mcp__helpdesk__archiveTicket")!;
      expect(await writeEntry.authorizeApproval!(authContext, { id: "TK-1" }, { id: "TK-1" })).toBe(
        true,
      );
      await publishBindings(admin, "mcpServerIds", []);
      expect(await writeEntry.authorizeApproval!(authContext, { id: "TK-1" }, { id: "TK-1" })).toBe(
        false,
      );
    } finally {
      await loaded.close();
    }

    // Delete server cleans up configuration.
    expect((await admin.json("/api/agents/mcp-servers/helpdesk", "DELETE")).status).toBe(200);

    // Verify audit diffs recorded authHeaderNames without leaking secret values.
    const finalAudits = await h.db
      .select({ action: schema.sysAuditLogs.action, payload: schema.sysAuditLogs.payload })
      .from(schema.sysAuditLogs);
    const mcpAudits = finalAudits.filter((entry) => entry.action.startsWith("agent:mcp:"));
    expect(mcpAudits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: PERMISSIONS.AGENT_MCP_CREATE,
          payload: expect.objectContaining({
            before: null,
            after: expect.objectContaining({
              slug: "helpdesk",
              authHeaderNames: ["x-mcp-token"],
            }),
          }),
        }),
        expect.objectContaining({
          action: PERMISSIONS.AGENT_MCP_UPDATE,
          payload: expect.objectContaining({
            before: expect.objectContaining({ slug: "helpdesk", status: "disabled" }),
            after: expect.objectContaining({ slug: "helpdesk", status: "active" }),
          }),
        }),
        expect.objectContaining({
          action: PERMISSIONS.AGENT_MCP_TEST,
          payload: expect.objectContaining({
            meta: expect.objectContaining({
              slug: "helpdesk",
              ok: true,
              discoveredToolCount: 3,
            }),
          }),
        }),
        expect.objectContaining({
          action: PERMISSIONS.AGENT_MCP_DELETE,
          payload: expect.objectContaining({
            before: expect.objectContaining({ slug: "helpdesk" }),
            after: null,
          }),
        }),
      ]),
    );
    expect(JSON.stringify(mcpAudits)).not.toContain(secretToken);
  });

  it("rejects unauthorized roles, out-of-scope permissions, impersonation, SSRF redirects, and redacts lastTestError", async () => {
    const createScopedUser = async (username: string, permissionCodes: string[]) => {
      const roleResp = await admin.json("/api/roles", "POST", {
        name: `Role ${username}`,
        code: `role_${username}`,
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes,
      });
      expect(roleResp.status).toBe(201);
      const { id: roleId } = (await roleResp.json()) as { id: number };
      const user = await h.createUser({
        name: username,
        username,
        email: `${username}@example.com`,
        password: "Password123!",
        deptId: h.seeded!.rootDepartment.id,
      });
      expect(
        (await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [roleId] })).status,
      ).toBe(200);
      return { id: user.id, session: await h.signIn(username, "Password123!") };
    };

    const unprivileged = await createScopedUser("mcp_none", [PERMISSIONS.AGENT_CHAT]);
    const listOnly = await createScopedUser("mcp_viewer", [PERMISSIONS.AGENT_MCP_LIST]);
    const operator = await createScopedUser("mcp_operator", [
      PERMISSIONS.AGENT_MCP_LIST,
      PERMISSIONS.AGENT_MCP_CREATE,
      PERMISSIONS.AGENT_MCP_UPDATE,
      PERMISSIONS.AGENT_MCP_DELETE,
      PERMISSIONS.SYSTEM_USER_LIST,
    ]);

    const options = await operator.session.request("/api/agents/mcp-servers/options");
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({
      permissions: expect.arrayContaining([
        expect.objectContaining({ code: PERMISSIONS.SYSTEM_USER_LIST }),
      ]),
    });
    expect((await unprivileged.session.request("/api/agents/mcp-servers/options")).status).toBe(
      403,
    );

    // Unprivileged user rejected on all agent:mcp:* endpoints.
    expect((await unprivileged.session.request("/api/agents/mcp-servers")).status).toBe(403);
    expect(
      (
        await unprivileged.session.json("/api/agents/mcp-servers", "POST", {
          slug: "no-access",
          name: "No Access",
          transport: "http",
          url: mcpServer.url,
        })
      ).status,
    ).toBe(403);

    // List-only user can GET but cannot mutate or test.
    expect((await listOnly.session.request("/api/agents/mcp-servers")).status).toBe(200);
    expect(
      (
        await listOnly.session.json("/api/agents/mcp-servers", "POST", {
          slug: "viewer-nope",
          name: "Nope",
          transport: "http",
          url: mcpServer.url,
        })
      ).status,
    ).toBe(403);
    expect((await listOnly.session.json("/api/agents/mcp-servers/x/test", "POST")).status).toBe(
      403,
    );
    expect((await listOnly.session.json("/api/agents/mcp-servers/x", "DELETE")).status).toBe(403);

    // Operator cannot assign a permission outside their Authorization Snapshot (create & update).
    expect(
      (
        await operator.session.json("/api/agents/mcp-servers", "POST", {
          slug: "scope-escalation",
          name: "Scope Escalation",
          transport: "http",
          url: mcpServer.url,
          requiredPermissions: [PERMISSIONS.SYSTEM_USER_DELETE],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await operator.session.json("/api/agents/mcp-servers", "POST", {
          slug: "scope-ok",
          name: "Scope OK",
          transport: "http",
          url: mcpServer.url,
          requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await operator.session.json("/api/agents/mcp-servers/scope-ok", "PUT", {
          name: "Scope OK",
          transport: "http",
          url: mcpServer.url,
          requiredPermissions: [PERMISSIONS.SYSTEM_USER_DELETE],
          toolPolicy: [],
          timeoutMs: 5_000,
          status: "disabled",
        })
      ).status,
    ).toBe(403);

    const statusPath = "/api/agents/mcp-servers/scope-ok/status";
    expect((await listOnly.session.json(statusPath, "PATCH", { status: "active" })).status).toBe(
      403,
    );
    const toggle = await operator.session.json(statusPath, "PATCH", { status: "active" });
    expect(toggle.status).toBe(200);
    expect(await toggle.json()).toMatchObject({
      status: "active",
      requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
    });

    await privateDefinition(admin, "private-mcp-agent", h.seeded!.superAdminRole.id);
    const privatePath = "/api/agents/mcp-servers/private-mcp";
    expect(
      (
        await admin.json("/api/agents/mcp-servers", "POST", {
          slug: "private-mcp",
          name: "Private",
          transport: "http",
          url: mcpServer.url,
          status: "active",
        })
      ).status,
    ).toBe(201);
    await publishBindings(admin, "mcpServerIds", ["private-mcp"], "private-mcp-agent");
    expect(
      (await operator.session.json(privatePath + "/status", "PATCH", { status: "active" })).status,
    ).toBe(403);
    expect((await operator.session.json(privatePath, "DELETE")).status).toBe(403);
    expect((await admin.json(privatePath, "DELETE")).status).toBe(200);

    // Impersonation session is rejected on all MCP endpoints.
    const impResp = await admin.json(`/api/users/${operator.id}/impersonate`, "POST");
    expect(impResp.status).toBe(200);
    const impHeaders = {
      Cookie: impResp.headers.get("set-cookie")!.split(";")[0]!,
      Origin: TEST_BASE_URL,
      "Content-Type": "application/json",
    };
    expect(
      (
        await h.app.request(statusPath, {
          method: "PATCH",
          headers: impHeaders,
          body: JSON.stringify({ status: "disabled" }),
        })
      ).status,
    ).toBe(403);
    const impListRes = await h.app.request("/api/agents/mcp-servers", { headers: impHeaders });
    expect(impListRes.status).toBe(403);
    expect(await impListRes.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
    const impTestRes = await h.app.request("/api/agents/mcp-servers/scope-ok/test", {
      method: "POST",
      headers: impHeaders,
    });
    expect(impTestRes.status).toBe(403);
    expect(await impTestRes.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
    const impDeleteRes = await h.app.request("/api/agents/mcp-servers/scope-ok", {
      method: "DELETE",
      headers: impHeaders,
    });
    expect(impDeleteRes.status).toBe(403);
    expect(await impDeleteRes.json()).toMatchObject({
      messageKey: "errors.impersonationReadOnly",
    });

    // SSRF redirect rejected during discovery test.
    expect(
      (
        await admin.json("/api/agents/mcp-servers", "POST", {
          slug: "redirect-gw",
          name: "Redirect Gateway",
          transport: "http",
          url: mcpServer.redirectUrl,
          timeoutMs: 3_000,
        })
      ).status,
    ).toBe(201);
    const redirectTest = await admin.json(
      "/api/agents/mcp-servers/redirect-gw/test",
      "POST",
      undefined,
      { "Accept-Language": "en-US" },
    );
    expect(redirectTest.status).toBe(200);
    const redirectBody = (await redirectTest.json()) as { ok: boolean; error: string | null };
    expect(redirectBody.ok).toBe(false);
    expect(redirectBody.error).toContain("Could not connect to the MCP tool source:");
    expect(redirectBody.error).toContain("blocked");

    // Reflected auth header and Bearer token are redacted from lastTestError and audit logs.
    const opaqueHeaderSecret = "opaque-mcp-gateway-secret-7766";
    expect(
      (
        await admin.json("/api/agents/mcp-servers", "POST", {
          slug: "leak-gw",
          name: "Leak Gateway",
          transport: "http",
          url: mcpServer.leakErrorUrl,
          authHeaders: { "x-mcp-token": "Basic " + opaqueHeaderSecret },
          timeoutMs: 3_000,
        })
      ).status,
    ).toBe(201);
    const leakTest = await admin.json("/api/agents/mcp-servers/leak-gw/test", "POST", undefined, {
      "Accept-Language": "en-US",
    });
    expect(leakTest.status).toBe(200);
    const leakBody = (await leakTest.json()) as { ok: boolean; error: string | null };
    expect(leakBody.ok).toBe(false);
    expect(leakBody.error).not.toContain(opaqueHeaderSecret);
    expect(leakBody.error).not.toContain("sk-upstream-bearer-999");

    const [leakRow] = await h.db
      .select({ lastTestError: schema.agentMcpServers.lastTestError })
      .from(schema.agentMcpServers)
      .where(eq(schema.agentMcpServers.slug, "leak-gw"));
    expect(leakRow?.lastTestError).not.toContain(opaqueHeaderSecret);
    expect(leakRow?.lastTestError).not.toContain("sk-upstream-bearer-999");
    const leakAudits = await h.db.select().from(schema.sysAuditLogs);
    expect(JSON.stringify(leakAudits)).not.toContain(opaqueHeaderSecret);
    expect(JSON.stringify(leakAudits)).not.toContain("sk-upstream-bearer-999");
  });
});
