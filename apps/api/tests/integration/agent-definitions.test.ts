import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, assert, beforeAll, expect, it } from "vitest";

import { seedSystem } from "../../src/lib/seed";
import { agentTurn } from "../support/agent-turn";
import {
  createTestSession,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const adapter = fakeText();
const definitions = "/api/agents/definitions";
let h: ApiTestHarness;
let admin: TestSession;

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: { adapter, sampleRate: 0, mcpAllowedHosts: ["127.0.0.1:1"] },
  });
  admin = await h.signIn("admin", "Admin123!");
});
afterAll(async () => h?.dispose());

it("keeps the seeded Copilot available and protects it from deletion", async () => {
  const list = await admin.request(definitions);
  expect(list.status).toBe(200);
  const [builtin] = (await list.json()) as Pick<
    typeof schema.agentDefinitions.$inferSelect,
    "slug" | "isBuiltin"
  >[];
  assert.isDefined(builtin);
  const { slug, isBuiltin, ...settings } = builtin;
  expect(slug).toBe("copilot");
  expect(isBuiltin).toBe(true);
  expect(settings).toMatchObject({ status: "active" });
  const path = definitions + "/" + slug;
  const revised = await admin.json(path, "PUT", { ...settings, systemPrompt: "Use short answers" });
  expect(revised.status).toBe(200);
  const expected = { ...builtin, systemPrompt: "Use short answers" };
  expect(await revised.json()).toMatchObject(expected);
  await seedSystem({ db: h.db });
  expect(await (await admin.request(definitions)).json()).toEqual([expected]);
  expect((await admin.json(path, "PUT", { ...settings, status: "disabled" })).status).toBe(409);
  expect((await admin.request(definitions + "/copilot", { method: "DELETE" })).status).toBe(409);
  expect(await (await admin.request("/api/agents/available")).json()).toEqual([
    { slug: "copilot", name: "Copilot", description: "" },
  ]);
});

const fields = {
  name: "Operations",
  description: "On-call",
  systemPrompt: "Internal playbook",
  status: "active",
  modelConfig: null,
  tools: ["countMyConversations"],
  skillIds: [],
  mcpServerIds: [],
  knowledgeBaseIds: [],
  codeModeEnabled: false,
  departmentAuditSkill: false,
  delegateAgentSlugs: [],
  maxDelegationDepth: 2,
  maxDelegationsPerRun: 5,
  allowedRoleIds: [],
};
it("creates a unique definition, replaces bindings and retires its historical slug", async () => {
  const slug = "ops";
  const path = definitions + "/" + slug;
  const create = () => admin.json(definitions, "POST", { slug, ...fields });
  expect((await create()).status).toBe(201);
  expect((await create()).status).toBe(409);
  const skill = await admin.json("/api/agents/skills", "POST", {
    slug: "report",
    name: "Report",
    description: "Daily report",
    contentMd: "Instructions",
    requiredPermissions: [],
    agentIds: ["copilot", slug],
    status: "active",
  });
  expect(skill.status).toBe(201);
  const { id } = (await skill.json()) as { id: number };
  expect(await (await admin.request(definitions)).json()).toContainEqual({
    ...fields,
    slug,
    isBuiltin: false,
    stopAfterWrite: null,
    skillIds: [id],
  });
  expect((await admin.json(path, "PUT", { ...fields, status: "disabled" })).status).toBe(200);
  expect(await (await admin.request("/api/agents/skills")).json()).toContainEqual(
    expect.objectContaining({ id, agentIds: ["copilot"] }),
  );
  expect((await admin.request(path, { method: "DELETE" })).status).toBe(200);
  const audits = (
    await h.db
      .select({
        action: schema.sysAuditLogs.action,
        payload: schema.sysAuditLogs.payload,
        status: schema.sysAuditLogs.statusCode,
      })
      .from(schema.sysAuditLogs)
  ).filter((row) => row.action.startsWith("agent:definition:") && row.status < 300);
  expect(audits).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: PERMISSIONS.AGENT_DEFINITION_CREATE,
        payload: expect.objectContaining({
          after: expect.objectContaining({ slug, promptLength: fields.systemPrompt.length }),
        }),
      }),
      expect.objectContaining({
        action: PERMISSIONS.AGENT_DEFINITION_UPDATE,
        payload: expect.objectContaining({
          before: expect.objectContaining({ skillIds: [id] }),
          after: expect.objectContaining({ skillIds: [] }),
        }),
      }),
      expect.objectContaining({
        action: PERMISSIONS.AGENT_DEFINITION_DELETE,
        payload: expect.objectContaining({
          before: expect.objectContaining({ slug }),
          after: null,
        }),
      }),
    ]),
  );
  expect(JSON.stringify(audits)).not.toContain(fields.systemPrompt);
  expect((await create()).status).toBe(409);
  expect(
    (
      await admin.json("/api/agents/skills", "POST", {
        slug: "invalid",
        name: "Report",
        description: "Daily",
        contentMd: "Instructions",
        requiredPermissions: [],
        agentIds: [slug],
        status: "active",
      })
    ).status,
  ).toBe(400);
});

it("intersects Role visibility, tool and skill permissions on every turn and isolates thread access", async () => {
  const role = await admin.json("/api/roles", "POST", {
    name: "Analyst",
    code: "analyst",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.AGENT_DEFINITION_CREATE,
      PERMISSIONS.AGENT_DEFINITION_UPDATE,
    ],
  });
  const { id } = (await role.json()) as { id: number };
  const user = await h.createUser({
    name: "Analyst",
    username: "analyst",
    email: "analyst@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect((await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [id] })).status).toBe(200);
  const analyst = await h.signIn("analyst", "Password123!");
  expect((await analyst.request(definitions)).status).toBe(403);
  const requiredPermissions = [PERMISSIONS.SYSTEM_ROLE_LIST];
  const skill = await admin.json("/api/agents/skills", "POST", {
    slug: "restricted",
    name: "Restricted",
    description: "Secret",
    contentMd: "Private",
    requiredPermissions,
    agentIds: [],
    status: "active",
  });
  const server = await admin.json("/api/agents/mcp-servers", "POST", {
    slug: "restricted",
    name: "Restricted",
    url: "http://127.0.0.1:1/mcp",
    transport: "http",
    requiredPermissions,
    agentIds: [],
  });
  expect(server.status).toBe(201);
  const skillIds = [((await skill.json()) as { id: number }).id];
  const mcpServerIds = [((await server.json()) as { id: number }).id];
  for (const extra of [
    { tools: ["listRoles"] },
    { skillIds },
    { mcpServerIds },
    { codeModeEnabled: true },
    { departmentAuditSkill: true },
  ]) {
    expect(
      (await analyst.json(definitions, "POST", { ...fields, slug: "not-allowed", ...extra }))
        .status,
    ).toBe(403);
  }
  const input = {
    ...fields,
    tools: ["countMyConversations", "listRoles", "openUsers"],
    skillIds,
    mcpServerIds,
    allowedRoleIds: [id],
  };
  expect((await admin.json(definitions, "POST", { slug: "research", ...input })).status).toBe(201);
  expect((await analyst.json(definitions + "/research", "PUT", fields)).status).toBe(403);
  expect(await (await analyst.request("/api/agents/available")).json()).toContainEqual({
    slug: "research",
    name: fields.name,
    description: fields.description,
  });
  const base = "/api/agents/research";
  expect(await (await analyst.request(base + "/skills")).json()).toEqual([]);
  expect(await (await admin.request(base + "/skills")).json()).toEqual([
    { name: "restricted", description: "Secret" },
  ]);
  let names: string[] = [];
  let prompts = "";
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((t) => t.name) ?? [];
      prompts = JSON.stringify(request.systemPrompts);
      return { text: "Answer" };
    },
  ]);
  const res = await analyst.json(base + "/chat", "POST", agentTurn("custom-thread", "custom-run"));
  expect(await res.text()).toContain("Answer");
  expect(prompts).toContain(fields.systemPrompt);
  expect(names).toContain("countMyConversations");
  expect(names).not.toContain("openUsers");
  expect(names).not.toContain("__lazy__tool__discovery__");
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((t) => t.name) ?? [];
      return { text: "Admin answer" };
    },
  ]);
  const privileged = await admin.json(
    base + "/chat",
    "POST",
    agentTurn("admin-thread", "admin-run"),
  );
  expect(await privileged.text()).toContain("Admin answer");
  expect(names).toContain("openUsers");
  expect(names).not.toContain("updateUserStatus");
  expect(names).not.toContain("readAttachment");
  expect(await (await admin.request("/api/agents/mcp-servers")).json()).toContainEqual(
    expect.objectContaining({ slug: "restricted", agentIds: ["research"] }),
  );
  expect(await (await analyst.request(base + "/threads")).json()).toMatchObject([
    { id: "custom-thread" },
  ]);
  expect(await (await analyst.request("/api/agents/copilot/threads")).json()).toEqual([]);
  expect(
    (await analyst.json("/api/agents/copilot/threads/custom-thread", "PATCH", { title: "Leak" }))
      .status,
  ).toBe(404);
  expect((await analyst.request("/api/agents/copilot/chat?threadId=custom-thread")).status).toBe(
    403,
  );
  const denied = await analyst.json(base + "/chat", "POST", {
    ...agentTurn("custom-thread", "forbidden-skill"),
    forwardedProps: { skillName: "restricted" },
  });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ reasonCode: "SKILL_UNAVAILABLE" });
  expect(
    (
      await admin.json(definitions + "/research", "PUT", {
        ...input,
        tools: [],
        systemPrompt: "Revised playbook",
      })
    ).status,
  ).toBe(200);
  adapter.setResponses([
    ({ request }) => {
      names = request.tools?.map((t) => t.name) ?? [];
      prompts = JSON.stringify(request.systemPrompts);
      return { text: "Revised answer" };
    },
  ]);
  const next = await analyst.json(base + "/chat", "POST", agentTurn("custom-thread", "second-run"));
  expect(await next.text()).toContain("Revised answer");
  expect(prompts).toContain("Revised playbook");
  expect(names).not.toContain("countMyConversations");
  const other = await admin.json("/api/roles", "POST", {
    name: "Other",
    code: "other",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  const otherId = ((await other.json()) as { id: number }).id;
  expect(
    (await admin.json(definitions + "/research", "PUT", { ...input, allowedRoleIds: [otherId] }))
      .status,
  ).toBe(200);
  expect(await (await analyst.request("/api/agents/available")).json()).toMatchObject([
    { slug: "copilot" },
  ]);
  for (const endpoint of ["/skills", "/capabilities", "/threads", "/chat?threadId=custom-thread"]) {
    expect((await analyst.request(base + endpoint)).status).toBe(404);
  }
  expect(
    (await admin.json(definitions + "/research", "PUT", { ...input, status: "disabled" })).status,
  ).toBe(200);
  expect(
    (await admin.json(base + "/chat", "POST", agentTurn("disabled", "disabled-run"))).status,
  ).toBe(404);
});

it("blocks definition mutations during Impersonation", async () => {
  const role = await admin.json("/api/roles", "POST", {
    name: "Editor",
    code: "editor",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [
      PERMISSIONS.AGENT_DEFINITION_CREATE,
      PERMISSIONS.AGENT_DEFINITION_UPDATE,
      PERMISSIONS.AGENT_DEFINITION_DELETE,
    ],
  });
  const user = await h.createUser({
    name: "Editor",
    username: "editor",
    email: "editor@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  await admin.json(`/api/users/${user.id}`, "PATCH", {
    roleIds: [((await role.json()) as { id: number }).id],
  });
  const imp = await admin.json(`/api/users/${user.id}/impersonate`, "POST");
  expect(imp.status).toBe(200);
  const session = createTestSession(h.app, imp.headers.getSetCookie());
  for (const response of [
    await session.json(definitions, "POST", { ...fields, slug: "imp" }),
    await session.json(definitions + "/copilot", "PUT", fields),
    await session.json(definitions + "/copilot", "DELETE"),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
  }
});

it("checks both Role membership and governance before changing an Agent Definition", async () => {
  async function role(code: string, permissionCodes: string[]) {
    const response = await admin.json("/api/roles", "POST", {
      name: code,
      code,
      permissionCodes,
      dataScope: DATA_SCOPES.SELF,
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: number }).id;
  }
  const own = await role("definition_editor", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_DEFINITION_LIST,
    PERMISSIONS.AGENT_DEFINITION_CREATE,
    PERMISSIONS.AGENT_DEFINITION_UPDATE,
    PERMISSIONS.AGENT_DEFINITION_DELETE,
  ]);
  const other = await role("definition_peer", [PERMISSIONS.AGENT_CHAT]);
  const elevated = await role("definition_manager", [PERMISSIONS.SYSTEM_USER_DELETE]);
  const created = await admin.json("/api/users", "POST", {
    name: "Designer",
    username: "designer",
    email: "designer@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [own],
  });
  expect(created.status).toBe(201);
  const editor = await h.signIn("designer", "Password123!");
  const allowed = { ...fields, allowedRoleIds: [own] };
  expect((await editor.json(definitions, "POST", { slug: "own", ...allowed })).status).toBe(201);
  for (const [slug, allowedRoleIds] of [
    ["peer", [other]],
    ["mixed", [own, elevated]],
    ["protected", [own, h.seeded!.superAdminRole.id]],
  ] as const) {
    const input = { ...fields, allowedRoleIds };
    expect((await editor.json(definitions, "POST", { slug, ...input })).status).toBe(403);
    expect((await editor.json(definitions + "/own", "PUT", input)).status).toBe(403);
    expect((await admin.json(definitions, "POST", { slug, ...input })).status).toBe(201);
    expect((await editor.json(definitions + "/" + slug, "PUT", allowed)).status).toBe(403);
    expect((await editor.json(definitions + "/" + slug, "DELETE")).status).toBe(403);
  }
  expect(
    (await editor.json(definitions + "/copilot", "PUT", { ...fields, name: "Copilot" })).status,
  ).toBe(403);
  expect((await editor.json(definitions + "/copilot", "DELETE")).status).toBe(403);
  const list = await (await editor.request(definitions)).json();
  expect(list).toContainEqual(expect.objectContaining({ slug: "own" }));
  expect(list).toContainEqual(expect.objectContaining({ slug: "mixed" }));
  expect(list).not.toContainEqual(expect.objectContaining({ slug: "peer" }));
});

it("checks the editor's Roles when adding or removing Skill and MCP Tool Source bindings", async () => {
  const role = await admin.json("/api/roles", "POST", {
    name: "Binder",
    code: "binder",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [
      PERMISSIONS.AGENT_SKILL_CREATE,
      PERMISSIONS.AGENT_SKILL_UPDATE,
      PERMISSIONS.AGENT_MCP_CREATE,
      PERMISSIONS.AGENT_MCP_UPDATE,
    ],
  });
  const created = await admin.json("/api/users", "POST", {
    name: "Binder",
    username: "binder",
    email: "binder@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [((await role.json()) as { id: number }).id],
  });
  expect(created.status).toBe(201);
  const editor = await h.signIn("binder", "Password123!");
  const hidden = "private-agent";
  const createdAgent = await admin.json(definitions, "POST", {
    ...fields,
    slug: hidden,
    allowedRoleIds: [h.seeded!.superAdminRole.id],
  });
  expect(createdAgent.status).toBe(201);
  const skills = "/api/agents/skills";
  const servers = "/api/agents/mcp-servers";
  const options = await editor.request(skills + "/options");
  const { agents } = (await options.json()) as { agents: { slug: string }[] };
  expect(agents).toContainEqual(expect.objectContaining({ slug: "copilot" }));
  expect(agents).not.toContainEqual(expect.objectContaining({ slug: hidden }));
  const skill = {
    name: "Guide",
    description: "Guide",
    contentMd: "Steps",
    status: "active",
    requiredPermissions: [],
  };
  const server = {
    name: "Help",
    url: "http://127.0.0.1:1/mcp",
    transport: "http",
    requiredPermissions: [],
    status: "disabled",
    timeoutMs: 10000,
  };
  for (const [endpoint, body, update] of [
    [skills, skill, skill],
    [servers, server, { ...server, toolPolicy: [] }],
  ] as const) {
    const path = endpoint + "/bound";
    const restricted = { ...body, slug: "bound", agentIds: [hidden] };
    expect((await editor.json(endpoint, "POST", restricted)).status).toBe(403);
    expect(
      (await editor.json(endpoint, "POST", { ...restricted, agentIds: ["copilot"] })).status,
    ).toBe(201);
    expect((await editor.json(path, "PUT", { ...update, agentIds: [hidden] })).status).toBe(403);
    expect((await admin.json(path, "PUT", { ...update, agentIds: [hidden] })).status).toBe(200);
    expect((await editor.json(path, "PUT", { ...update, agentIds: [] })).status).toBe(403);
  }
});
