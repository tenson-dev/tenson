import { fakeText } from "@tenson/agent/testing";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../support/harness";

const path = "/api/agents/mcp-servers";
const endpoint = path + "/export";
const source = {
  name: "Reports",
  description: "Read reports",
  transport: "http",
  url: "http://127.0.0.1:1/mcp",
  authMode: "header",
  authHeaderName: "Authorization",
  customHeaders: { "X-Team": "north" },
  timeoutMs: 5000,
  requiredPermissions: [PERMISSIONS.SYSTEM_USER_LIST],
  agentIds: ["copilot"],
};
const tool = { name: "read", enabled: true, riskLevel: "read", description: "Read a report" };

describe("MCP Tool Source JSON export", () => {
  let h: ApiTestHarness;
  let admin: TestSession;

  beforeAll(async () => {
    h = await createApiTestHarness({
      seed: true,
      agent: { adapter: fakeText(), mcpAllowedHosts: ["127.0.0.1:1"] },
    });
    admin = await h.signIn("admin", "Admin123!");
    expect(
      (
        await admin.json(path, "POST", {
          slug: "reports",
          ...source,
          authHeaderValue: "Bearer confidential",
        })
      ).status,
    ).toBe(201);
    const updated = await admin.json(path + "/reports", "PUT", {
      ...source,
      status: "disabled",
      toolPolicy: [
        { ...tool, inputSchema: { example: "confidential" }, discoveredAt: "2026-01-01" },
      ],
    });
    expect(updated.status).toBe(200);
    expect(
      (
        await admin.json(path, "POST", {
          slug: "public",
          name: "Public",
          transport: "sse",
          url: "http://127.0.0.1:1/sse?api_key=private-key&team=north",
          authHeaders: { "X-API-Key": "private-key", Authorization: "Bearer confidential" },
        })
      ).status,
    ).toBe(201);
  });

  afterAll(async () => {
    await h?.dispose();
  });

  it("exports only public connection and policy fields without credentials or discovery payloads", async () => {
    const response = await admin.request(endpoint);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      exportedAt: expect.any(String),
      servers: [
        { slug: "reports", ...source, authHeaderNames: ["Authorization"], toolPolicy: [tool] },
        {
          slug: "public",
          name: "Public",
          description: null,
          transport: "sse",
          url: "http://127.0.0.1:1/sse?api_key=%5BREDACTED%5D&team=north",
          authMode: "header",
          authHeaderName: "Authorization",
          authHeaderNames: ["Authorization", "X-API-Key"],
          customHeaders: {},
          timeoutMs: 10000,
          requiredPermissions: [],
          agentIds: ["copilot"],
          toolPolicy: [],
        },
      ],
    });
  });

  it("exports just the requested slug and records the GET in the Audit Log", async () => {
    const response = await admin.request(endpoint + "?slug=reports");
    expect(await response.json()).toMatchObject({
      servers: [
        { slug: "reports", ...source, authHeaderNames: ["Authorization"], toolPolicy: [tool] },
      ],
    });
    const logs = await admin.request("/api/logs/audit?action=" + PERMISSIONS.AGENT_MCP_LIST);
    expect(await logs.json()).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ path: endpoint, statusCode: 200 })]),
    });
  });

  it("requires list Permission, scopes both exports and blocks Impersonation", async () => {
    const username = "mcp_export";
    const password = "Password123!";
    const user = await h.createUser({
      username,
      name: username,
      password,
      email: "mcp-export@example.com",
      deptId: h.seeded!.rootDepartment.id,
    });
    const viewer = await h.signIn(username, password);
    expect((await viewer.request(endpoint)).status).toBe(403);

    const role = await admin.json("/api/roles", "POST", {
      name: "MCP viewer",
      code: "mcp_viewer",
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes: [PERMISSIONS.AGENT_MCP_LIST],
    });
    expect(role.status).toBe(201);
    const { id } = (await role.json()) as { id: number };
    expect((await admin.json("/api/users/" + user.id, "PATCH", { roleIds: [id] })).status).toBe(
      200,
    );
    expect(await (await viewer.request(endpoint)).json()).toMatchObject({
      servers: [{ slug: "public" }],
    });
    expect(await (await viewer.request(endpoint + "?slug=reports")).json()).toMatchObject({
      servers: [],
    });

    const start = await admin.json("/api/users/" + user.id + "/impersonate", "POST");
    expect(start.status).toBe(200);
    const impersonated = createTestSession(h.app, start.headers.getSetCookie());
    const blocked = await impersonated.request(endpoint);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
  });
});
