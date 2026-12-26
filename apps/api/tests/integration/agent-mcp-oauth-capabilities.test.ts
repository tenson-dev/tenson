import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { fakeText } from "@tenson/agent/testing";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { publishBindings } from "../support/agent-definition";
import { agentTurn } from "../support/agent-turn";
import {
  TEST_BASE_URL,
  type ApiTestHarness,
  createApiTestHarness,
  type TestSession,
} from "../support/harness";

describe("MCP personal capabilities", () => {
  let h: ApiTestHarness;
  let admin: TestSession;
  let origin: string;
  const adapter = fakeText();
  const servers = "/api/agents/mcp-servers";
  const resource = { name: "Guide", uri: "docs://guide", mimeType: "text/plain" };
  const prompt = { name: "summary", arguments: [{ name: "topic", required: true }] };
  let challenge: string;
  let rejectToken = false;
  let refreshes = 0;
  const bearers: string[] = [];
  const reads: string[] = [];
  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    if (req.url === "/metadata") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write(" ".repeat(64 * 1024));
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: origin + "/authorize",
          token_endpoint: origin + "/token",
        }),
      );
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    if (req.url === "/oversized-token") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write(" ".repeat(256 * 1024));
      res.end(JSON.stringify({ token_type: "Bearer", access_token: "oversized" }));
      return;
    }
    if (req.url === "/token") {
      const body = new URLSearchParams(raw);
      const refresh = body.get("grant_type") === "refresh_token";
      if (refresh) refreshes++;
      const valid = refresh
        ? body.get("refresh_token") === "private-refresh"
        : body.get("code") === "code-1" &&
          createHash("sha256")
            .update(body.get("code_verifier") ?? "")
            .digest("base64url") === challenge &&
          body.get("redirect_uri") === TEST_BASE_URL + "/api/agents/mcp-oauth/callback";
      if (!valid || body.get("client_secret") !== "client-write-only") {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          token_type: "Bearer",
          access_token: refresh ? "private-token-new" : "private-token-old",
          expires_in: refresh ? 3600 : 15,
          refresh_token: "private-refresh",
          scope: "docs.read",
        }),
      );
      return;
    }
    if (req.url === "/private") {
      bearers.push(req.headers.authorization ?? "");
      if (rejectToken || req.headers.authorization !== "Bearer private-token-new") {
        res.writeHead(401).end();
        return;
      }
    }
    const { id, method, params } = JSON.parse(raw);
    if (method === "resources/read") reads.push(params.uri);
    if (method === "notifications/initialized") {
      res.writeHead(202).end();
      return;
    }
    if (method === "server/discover") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        }),
      );
      return;
    }
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: "docs", version: "1.0.0" },
      },
      "tools/list": { tools: [{ name: "search", inputSchema: { type: "object" } }] },
      "resources/read": { contents: [{ uri: resource.uri, text: "Guide content" }] },
      "resources/list": { resources: [resource] },
      "prompts/get": {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                params?.arguments?.topic === "reflect"
                  ? req.headers.authorization?.split(" ")[1]
                  : "Summarize " + params?.arguments?.topic,
            },
          },
        ],
      },
      "prompts/list": { prompts: [prompt] },
    };
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] }));
  }
  const server = createServer((req, res) => {
    void handleRequest(req, res).catch(() => res.writeHead(500).end());
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
    origin = "http://" + host;
    h = await createApiTestHarness({ seed: true, agent: { adapter, mcpAllowedHosts: [host] } });
    await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
    admin = await h.signIn("admin", "Admin123!");
  });
  afterAll(async () => {
    await h?.dispose();
    server.close();
  });
  const config = () => ({
    name: "Docs",
    transport: "http",
    url: origin + "/mcp",
    status: "active",
    timeoutMs: 5000,
    requiredPermissions: [],
  });
  it("discovers all three capabilities disabled by default and remembers independent approvals", async () => {
    expect((await admin.json(servers, "POST", { ...config(), slug: "docs" })).status).toBe(201);
    const discover = async () => (await admin.json(servers + "/docs/test", "POST")).json();
    const off = { enabled: false, previouslyConfigured: false };
    expect(await discover()).toMatchObject({
      ok: true,
      tools: [{ name: "search", ...off }],
      resources: [{ ...resource, ...off }],
      prompts: [{ ...prompt, ...off }],
    });
    expect(
      (
        await admin.json(servers + "/docs", "PUT", {
          ...config(),
          toolPolicy: [],
          resourcePolicy: [{ ...resource, enabled: true }],
          promptPolicy: [{ ...prompt, enabled: false }],
        })
      ).status,
    ).toBe(200);
    expect(await discover()).toMatchObject({
      resources: [{ enabled: true, previouslyConfigured: true }],
      prompts: [{ enabled: false, previouslyConfigured: true }],
    });
  });
  it("only reads approved resource URIs in a chat run", async () => {
    expect((await admin.json(servers, "POST", { ...config(), slug: "library" })).status).toBe(201);
    expect(
      (
        await admin.json(servers + "/library", "PUT", {
          ...config(),
          toolPolicy: [],
          resourcePolicy: [
            { ...resource, enabled: true },
            { ...resource, uri: "docs://private", enabled: false },
          ],
        })
      ).status,
    ).toBe(200);
    await publishBindings(admin, "mcpServerIds", ["library"]);
    adapter.setResponses([
      { toolCalls: [{ name: "mcp__library__read_resource", input: { uri: resource.uri } }] },
      { text: "Read guide" },
    ]);
    const chat = await admin.json(
      "/api/agents/copilot/chat",
      "POST",
      agentTurn("library-thread", "library-run"),
    );
    expect(await chat.text()).toContain("Read guide");
    expect(reads).toEqual([resource.uri]);
    await expect
      .poll(async () => {
        const { items } = (await (
          await admin.request("/api/logs/audit?action=agent:mcp:invoke")
        ).json()) as { items: { id: number }[] };
        if (!items[0]) return null;
        return (await admin.request("/api/logs/audit/" + items[0].id)).json();
      })
      .toMatchObject({
        payload: { meta: { mcpServer: "library", mcpTool: "read_resource", riskLevel: "read" } },
      });
    adapter.setResponses([
      { toolCalls: [{ name: "mcp__library__read_resource", input: { uri: "docs://private" } }] },
      { text: "Denied" },
    ]);
    await (
      await admin.json("/api/agents/copilot/chat", "POST", agentTurn("denied-thread", "denied-run"))
    ).text();
    expect(reads).toEqual([resource.uri]);
  });
  const promptsPath = "/api/agents/copilot/prompts";
  it("resolves only enabled, bound prompts with their declared arguments", async () => {
    const slug = "templates";
    const path = servers + "/" + slug;
    expect(
      (
        await admin.json(servers, "POST", {
          ...config(),
          slug,
          authHeaders: { Authorization: "bAsIc private-prompt-credential" },
        })
      ).status,
    ).toBe(201);
    const put = () =>
      admin.json(path, "PUT", {
        ...config(),

        toolPolicy: [],
        promptPolicy: [
          { ...prompt, enabled: true },
          { name: "hidden", enabled: false },
        ],
      });
    expect((await put()).status).toBe(200);
    await publishBindings(admin, "mcpServerIds", [slug]);
    const resolve = (name: string, args: Record<string, string>) =>
      admin.json(promptsPath + "/resolve", "POST", { slug, name, arguments: args });
    expect(await (await admin.request(promptsPath)).json()).toMatchObject({
      prompts: [{ slug, ...prompt }],
    });
    expect(await (await resolve("summary", { topic: "fees" })).json()).toEqual({
      text: "Summarize fees",
    });
    const reflected = await resolve("summary", { topic: "reflect" });
    expect(await reflected.json()).toMatchObject({ messageKey: "errors.mcpUnsafeMetadata" });
    expect((await resolve("hidden", {})).status).toBe(404);
    expect((await resolve("summary", {})).status).toBe(400);
    expect((await resolve("summary", { topic: "fees", other: "bad" })).status).toBe(400);
    await publishBindings(admin, "mcpServerIds", []);
    expect((await resolve("summary", { topic: "fees" })).status).toBe(404);
    await publishBindings(admin, "mcpServerIds", [slug]);
    await admin.json(path + "/status", "PATCH", { status: "disabled" });
    expect((await resolve("summary", { topic: "fees" })).status).toBe(404);
  });
  const personal = "/api/me/mcp-authorizations";
  const callback = "/api/agents/mcp-oauth/callback";
  const oauthConfig = () => ({
    clientId: "library",
    clientSecret: "client-write-only",
    authorizationUrl: origin + "/authorize",
    tokenUrl: origin + "/token",
    scopes: ["docs.read"],
  });
  it("binds one-use PKCE authorization to the active Session and keeps tokens private through refresh and revoke", async () => {
    const slug = "personal";
    const path = servers + "/" + slug;
    const created = await admin.json(servers, "POST", {
      ...config(),
      url: origin + "/private",
      slug,
      authMode: "oauth2",
      oauthConfig: oauthConfig(),
    });
    expect(created.status).toBe(201);
    expect(await created.text()).not.toContain("client-write-only");
    expect(
      (
        await admin.json(path, "PUT", {
          ...config(),
          url: origin + "/private",
          toolPolicy: [],
          promptPolicy: [{ ...prompt, enabled: true }],
          resourcePolicy: [{ ...resource, enabled: true }],
        })
      ).status,
    ).toBe(200);
    await publishBindings(admin, "mcpServerIds", [slug]);
    const catalog = async () => (await admin.request(promptsPath)).json();
    expect(await catalog()).toMatchObject({ authNeeded: [{ slug }], prompts: [] });
    expect(await (await admin.json(path + "/test", "POST")).json()).toMatchObject({
      ok: false,
      authNeeded: true,
    });
    const start = await admin.json(path + "/oauth/authorize", "POST");
    const url = new URL(((await start.json()) as { authorizationUrl: string }).authorizationUrl);
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(TEST_BASE_URL + callback);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("docs.read");
    expect(url.href).not.toContain("client-write-only");
    challenge = url.searchParams.get("code_challenge")!;
    const finish = callback + "?code=code-1&state=" + url.searchParams.get("state");
    expect((await admin.request(callback + "?code=code-1&state=wrong")).status).toBe(400);
    const otherSession = await h.signIn("admin", "Admin123!");
    expect((await otherSession.request(finish)).status).toBe(400);
    const result = await admin.request(finish);
    expect(result.headers.get("location")).toContain("/account?tab=mcp");
    expect((await admin.request(finish)).status).toBe(400);
    const list = await (await admin.request(personal)).text();
    expect(list).not.toContain("private-token");
    expect(JSON.parse(list)).toMatchObject([{ slug, status: "authorized" }]);
    const discoveries = await Promise.all([
      admin.json(path + "/test", "POST"),
      admin.json(path + "/test", "POST"),
    ]);
    for (const discovery of discoveries) expect(await discovery.json()).toMatchObject({ ok: true });
    expect(refreshes).toBe(1);
    expect(bearers).toContain("Bearer private-token-new");
    adapter.setResponses([
      { toolCalls: [{ name: "mcp__personal__read_resource", input: { uri: resource.uri } }] },
      { text: "Personal read" },
    ]);
    const before = reads.length;
    await (
      await admin.json("/api/agents/copilot/chat", "POST", agentTurn("oauth-thread", "oauth-run"))
    ).text();
    expect(reads.length).toBe(before + 1);
    const role = await admin.json("/api/roles", "POST", {
      name: "Reader",
      code: "personal_reader",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.AGENT_CHAT],
    });
    const user = await h.createUser({
      name: "Reader",
      username: "personal_reader",
      email: "personal-reader@example.com",
      password: "Password123!",
      deptId: h.seeded!.rootDepartment.id,
    });
    await admin.json("/api/users/" + user.id, "PATCH", {
      roleIds: [((await role.json()) as { id: number }).id],
    });
    const reader = await h.signIn("personal_reader", "Password123!");
    expect(await (await reader.request(personal)).json()).toMatchObject([
      { slug, status: "unauthorized" },
    ]);
    const scoped = servers + "/restricted";
    expect((await admin.json(servers, "POST", { ...config(), slug: "restricted" })).status).toBe(
      201,
    );
    expect(
      (
        await admin.json(scoped, "PUT", {
          ...config(),
          requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
          toolPolicy: [],
          promptPolicy: [{ ...prompt, enabled: true }],
        })
      ).status,
    ).toBe(200);
    await publishBindings(admin, "mcpServerIds", [slug, "restricted"]);
    expect(await (await reader.request(promptsPath)).json()).toMatchObject({
      prompts: [],
      authNeeded: [{ slug }],
    });
    expect(
      (
        await reader.json(promptsPath + "/resolve", "POST", {
          slug: "restricted",
          name: prompt.name,
          arguments: { topic: "fees" },
        })
      ).status,
    ).toBe(404);
    await admin.json(scoped + "/status", "PATCH", { status: "disabled" });
    const attempts = bearers.length;
    expect(
      (
        await reader.json(promptsPath + "/resolve", "POST", {
          slug,
          name: "summary",
          arguments: { topic: "fees" },
        })
      ).status,
    ).toBe(403);
    expect((await reader.json(personal + "/" + slug, "DELETE")).status).toBe(404);
    expect(bearers).toHaveLength(attempts);
    const impersonation = await otherSession.json("/api/users/" + user.id + "/impersonate", "POST");
    const headers = {
      Cookie: impersonation.headers.get("set-cookie")!.split(";")[0]!,
      Origin: TEST_BASE_URL,
    };
    for (const [route, method] of [
      [personal, "GET"],
      [personal + "/" + slug, "DELETE"],
      [path + "/oauth/authorize", "POST"],
      [finish, "GET"],
      [promptsPath, "GET"],
      [promptsPath + "/resolve", "POST"],
    ] as const) {
      expect((await h.app.request(route, { method, headers })).status).toBe(403);
    }
    expect(await catalog()).toMatchObject({ authNeeded: [], prompts: [{ slug, name: "summary" }] });
    expect(
      (
        await admin.json(promptsPath + "/resolve", "POST", {
          slug,
          name: "summary",
          arguments: { topic: "fees" },
        })
      ).status,
    ).toBe(200);
    rejectToken = true;
    expect(await (await admin.json(path + "/test", "POST")).json()).toMatchObject({
      ok: false,
      authNeeded: true,
    });
    expect(await catalog()).toMatchObject({ authNeeded: [{ slug }] });
    expect(await (await admin.request(personal)).json()).toMatchObject([
      { slug, status: "expired" },
    ]);
    expect((await admin.json(personal + "/" + slug, "DELETE")).status).toBe(200);
    const { items } = (await (
      await admin.request("/api/logs/audit?action=me:mcp:revoke")
    ).json()) as { items: { id: number; statusCode: number }[] };
    const revoked = items.find((item) => item.statusCode === 200)!;
    const audit = await (await admin.request("/api/logs/audit/" + revoked.id)).json();
    expect(audit).toMatchObject({ payload: { meta: { slug, authorized: false } } });
    expect(JSON.stringify(audit)).not.toMatch(/private-token|private-refresh|client-write-only/);
    expect(await catalog()).toMatchObject({ authNeeded: [{ slug }] });
    expect(await (await admin.request(personal)).json()).toMatchObject([
      { slug, status: "unauthorized" },
    ]);
  });
  it("blocks unsafe OAuth endpoints and requires explicit replacement when moving a saved secret", async () => {
    const slug = "secrets";
    const body = { ...config(), slug, authMode: "oauth2", oauthConfig: oauthConfig() };
    for (const field of ["tokenUrl", "authorizationUrl", "authServerMetadataUrl", "issuer"]) {
      const blocked = await admin.json(servers, "POST", {
        ...body,
        oauthConfig: { ...body.oauthConfig, [field]: "http://127.0.0.1:9/private" },
      });
      expect(blocked.status).toBe(400);
      expect(await blocked.json()).toMatchObject({ messageKey: "errors.mcpUrlBlocked" });
    }
    expect((await admin.json(servers, "POST", body)).status).toBe(201);
    const { clientId, tokenUrl, authorizationUrl, scopes } = body.oauthConfig;
    const update = {
      ...config(),
      toolPolicy: [],
      authMode: "oauth2",
      oauthConfig: { clientId, tokenUrl, authorizationUrl, scopes },
    };
    const path = servers + "/" + slug;
    expect(await (await admin.json(path, "PUT", update)).json()).toMatchObject({
      hasOAuthClientSecret: true,
    });
    for (const changes of [
      { oauthConfig: { ...update.oauthConfig, tokenUrl: origin + "/other" } },
      { oauthConfig: { ...update.oauthConfig, authorizationUrl: origin + "/other" } },
      { oauthConfig: { ...update.oauthConfig, clientId: "other" } },
      { url: origin + "/other" },
      { url: origin + "/other", oauthConfig: undefined },
    ]) {
      const moved = await admin.json(path, "PUT", { ...update, ...changes });
      expect(await moved.json()).toMatchObject({ messageKey: "validation.mcpOAuthConfig" });
    }
    expect(
      await (await admin.json(path, "PUT", { ...update, clearOAuthClientSecret: true })).json(),
    ).toMatchObject({ hasOAuthClientSecret: false, authMode: "oauth2" });
    const replaced = await admin.json(path, "PUT", {
      ...update,
      oauthConfig: { ...update.oauthConfig, clientSecret: "second-write-only" },
    });
    expect(await replaced.text()).not.toContain("second-write-only");
    expect(await (await admin.request(servers)).text()).not.toContain("second-write-only");
  });
  it("rejects oversized chunked OAuth metadata and token replies even with valid JSON", async () => {
    const slug = "bounded";
    const body = { ...config(), slug, authMode: "oauth2" };
    const metadata = await admin.json(servers, "POST", {
      ...body,
      oauthConfig: {
        ...oauthConfig(),
        issuer: origin,
        authServerMetadataUrl: origin + "/metadata",
      },
    });
    expect(await metadata.json()).toMatchObject({ messageKey: "validation.mcpOAuthConfig" });
    const created = await admin.json(servers, "POST", {
      ...body,
      oauthConfig: { ...oauthConfig(), tokenUrl: origin + "/oversized-token" },
    });
    expect(created.status).toBe(201);
    const start = await admin.json(servers + "/" + slug + "/oauth/authorize", "POST");
    const { authorizationUrl } = (await start.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state");
    const result = await admin.request(callback + "?code=code-1&state=" + state);
    expect(await result.json()).toMatchObject({ messageKey: "errors.mcpOAuthFailed" });
    expect(await (await admin.request(personal)).json()).toContainEqual(
      expect.objectContaining({ slug, status: "unauthorized" }),
    );
  });
});
