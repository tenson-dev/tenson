import { fakeText, type FakeResponseStep } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { systemReadonlyTools } from "../../src/modules/agent/tools/system-tools";
import { createApiTestHarness, type ApiTestHarness, type TestSession } from "../support/harness";

const adapter = fakeText();
const chatPath = "/api/agents/copilot/chat";
const DISCOVERY_TOOL_NAME = "__lazy__tool__discovery__";

const SYSTEM_TOOL_NAMES = [
  "getDepartmentTree",
  "listRoles",
  "getRole",
  "compareRoles",
  "searchAuditLogs",
  "searchLoginLogs",
  "getSystemSettings",
] as const;

const call = (name: string, input: unknown) => ({ toolCalls: [{ name, input }] });
const discover = (toolNames: string[]) => call(DISCOVERY_TOOL_NAME, { toolNames });

let h: ApiTestHarness;
let admin: TestSession;
let chatOnly: TestSession;
let roleReader: TestSession;
let deptOnlyUser: TestSession;
let deptSubtreeUser: TestSession;
let customDeptUser: TestSession;
let selfDeptUser: TestSession;

let rootDeptId: number;
let alphaDeptId: number;
let alphaChildDeptId: number;
let betaDeptId: number;
let chatOnlyUserId: string;
let leftRoleId: number;
let rightRoleId: number;

async function runTurn(
  session: TestSession,
  threadId: string,
  steps: FakeResponseStep[],
  headers?: Record<string, string>,
) {
  const seenTools: string[] = [];
  const toolMessages: string[] = [];
  const systemHints: string[] = [];
  adapter.setResponses([
    ...steps.map((step, index): FakeResponseStep => {
      if (index === 0) {
        return ({ request }) => {
          seenTools.push(...(request.tools?.map((tool) => tool.name) ?? []));
          systemHints.push(JSON.stringify(request.systemPrompts ?? []));
          if (typeof step === "function") return step({ request } as never);
          return step;
        };
      }
      return step;
    }),
    ({ request }) => {
      for (const message of request.messages) {
        if (message.role === "tool" && typeof message.content === "string") {
          toolMessages.push(message.content);
        }
      }
      return { text: "Done" };
    },
  ]);

  const response = await session.json(
    chatPath,
    "POST",
    {
      threadId,
      runId: `run-${threadId}-${crypto.randomUUID().slice(0, 8)}`,
      context: [],
      tools: [],
      state: {},
      messages: [{ role: "user", id: crypto.randomUUID(), content: "Check system info" }],
    },
    headers,
  );
  expect(response.status).toBe(200);
  const sse = await response.text();
  expect(sse).toContain("RUN_FINISHED");
  return { sse, seenTools, toolMessages, systemHints };
}

function parseToolResult<T>(toolMessages: string[], index = toolMessages.length - 1): T {
  const raw = toolMessages[index];
  expect(raw).toBeDefined();
  return JSON.parse(raw!) as T;
}

async function createRole(input: {
  name: string;
  code: string;
  dataScope: string;
  permissionCodes: string[];
  customDeptIds?: number[];
}) {
  const res = await admin.json("/api/roles", "POST", input);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

async function createDept(name: string, parentId: number) {
  const res = await admin.json("/api/departments", "POST", { name, parentId });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

async function createDeptUser(username: string, deptId: number, roleIds: number[]) {
  const user = await h.createUser({
    name: username,
    username,
    email: `${username}@example.com`,
    password: "Password123!",
    deptId,
  });
  const patch = await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds });
  expect(patch.status).toBe(200);
  return user.id;
}

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: { adapter, sampleRate: 0 },
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  admin = await h.signIn("admin", "Admin123!");
  rootDeptId = h.seeded!.rootDepartment.id;

  alphaDeptId = await createDept("Alpha Dept", rootDeptId);
  alphaChildDeptId = await createDept("Alpha Child", alphaDeptId);
  betaDeptId = await createDept("Beta Dept", rootDeptId);

  const chatRoleId = await createRole({
    name: "Chat Only",
    code: "chat_only_tools",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  const roleReaderId = await createRole({
    name: "Role Reader",
    code: "role_reader_tools",
    dataScope: DATA_SCOPES.DEPT_AND_CHILD,
    permissionCodes: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_DEPT_LIST,
      PERMISSIONS.SYSTEM_ROLE_CREATE,
    ],
  });
  const deptScopeId = await createRole({
    name: "Dept Scope",
    code: "dept_scope_tools",
    dataScope: DATA_SCOPES.DEPT,
    permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_DEPT_LIST],
  });
  const subtreeScopeId = await createRole({
    name: "Subtree Scope",
    code: "subtree_scope_tools",
    dataScope: DATA_SCOPES.DEPT_AND_CHILD,
    permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_DEPT_LIST],
  });
  const customScopeId = await createRole({
    name: "Custom Scope",
    code: "custom_scope_tools",
    dataScope: DATA_SCOPES.CUSTOM,
    permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_DEPT_LIST],
    customDeptIds: [betaDeptId],
  });
  const selfScopeId = await createRole({
    name: "Self Dept Scope",
    code: "self_dept_scope_tools",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_DEPT_LIST],
  });

  leftRoleId = await createRole({
    name: "Diff Left",
    code: "diff_left",
    dataScope: DATA_SCOPES.DEPT,
    permissionCodes: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_DEPT_LIST,
    ],
  });
  rightRoleId = await createRole({
    name: "Diff Right",
    code: "diff_right",
    dataScope: DATA_SCOPES.CUSTOM,
    permissionCodes: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_ROLE_LIST,
      PERMISSIONS.SYSTEM_ROLE_CREATE,
    ],
    customDeptIds: [betaDeptId],
  });

  chatOnlyUserId = await createDeptUser("chat_only", rootDeptId, [chatRoleId]);
  await createDeptUser("role_reader", rootDeptId, [roleReaderId]);
  await createDeptUser("alpha_dept_user", alphaDeptId, [deptScopeId]);
  await createDeptUser("alpha_subtree_user", alphaDeptId, [subtreeScopeId]);
  await createDeptUser("alpha_child_user", alphaChildDeptId, [chatRoleId]);
  await createDeptUser("beta_custom_user", betaDeptId, [customScopeId]);
  await createDeptUser("self_dept_user", alphaDeptId, [selfScopeId]);

  chatOnly = await h.signIn("chat_only", "Password123!");
  roleReader = await h.signIn("role_reader", "Password123!");
  deptOnlyUser = await h.signIn("alpha_dept_user", "Password123!");
  deptSubtreeUser = await h.signIn("alpha_subtree_user", "Password123!");
  customDeptUser = await h.signIn("beta_custom_user", "Password123!");
  selfDeptUser = await h.signIn("self_dept_user", "Password123!");

  // Seed Audit Log & Login Log rows with exact UTC boundary timestamp and sensitive data.
  // 2026-06-15T16:30:00Z is 2026-06-16 00:30:00 in Asia/Shanghai, and 2026-06-15 16:30:00 in UTC.
  await h.db.insert(schema.sysAuditLogs).values([
    {
      actorType: "user",
      userId: chatOnlyUserId,
      sessionId: "sensitive-session-id-999",
      apiKeyId: "sensitive-apikey-id-888",
      action: "system:user:update",
      method: "PATCH",
      path: "/api/users/123?token=query-secret-xyz&apiKey=sk-1234567890",
      statusCode: 200,
      durationMs: 42,
      ip: "127.0.0.1",
      payload: {
        request: { password: "raw-body-password-secret", nested: "do-not-leak" },
        before: { name: "Old Name" },
        after: { name: "New Name" },
      },
      createdAt: new Date("2026-06-15T16:30:00.000Z"),
    },
    {
      actorType: "user",
      userId: h.seeded!.superAdminUserId,
      action: "system:role:delete",
      method: "DELETE",
      path: "/api/roles/999",
      statusCode: 403,
      durationMs: 12,
      ip: "127.0.0.2",
      payload: { request: { secret: "denied-secret" } },
      createdAt: new Date("2026-06-16T08:00:00.000Z"),
    },
  ]);

  await h.db.insert(schema.sysLoginLogs).values([
    {
      username: "chat_only",
      userId: chatOnlyUserId,
      status: "failure",
      failReason: "Invalid token=login-secret-token-abc Bearer verysecretbearer",
      ip: "10.0.0.1",
      userAgent: "TestAgent/1.0 apiKey=sk-ua-secret-99999",
      createdAt: new Date("2026-06-15T16:30:00.000Z"),
    },
    {
      username: "admin",
      userId: h.seeded!.superAdminUserId,
      status: "success",
      ip: "10.0.0.2",
      userAgent: "AdminBrowser/2.0",
      createdAt: new Date("2026-06-16T08:00:00.000Z"),
    },
  ]);

  // Seed System Settings including an unregistered secret key and an invalid raw override.
  await h.db.insert(schema.sysConfigs).values([
    {
      configKey: "sys.name",
      configValue: "Tenson Ops",
      name: "Site Name",
      isBuiltin: true,
    },
    {
      configKey: "sys.export.maxRows",
      configValue: "invalid-secret-raw-override-xyz",
      name: "Export Max Rows",
      isBuiltin: true,
    },
    {
      configKey: "smtp.password",
      configValue: "super-secret-smtp-password-never-expose",
      name: "SMTP Password",
      isBuiltin: false,
    },
  ]);
});

afterAll(async () => h?.dispose());

it("hides all system read-only tools from unauthorized Users and blocks hallucinated invocations", async () => {
  const { sse, seenTools, systemHints, toolMessages } = await runTurn(chatOnly, "unauth-all", [
    call("getDepartmentTree", {}),
    call("listRoles", {}),
    call("searchAuditLogs", {}),
    call("searchLoginLogs", {}),
    call("getSystemSettings", {}),
  ]);

  for (const name of SYSTEM_TOOL_NAMES) {
    expect(seenTools).not.toContain(name);
    expect(systemHints.join("")).not.toContain(name);
    expect(sse).not.toContain(name);
  }
  expect(toolMessages.join("")).not.toContain("Alpha Dept");
  expect(toolMessages.join("")).not.toContain("Tenson Ops");
});

it("scopes Department tree visibility and User counts strictly by Data Scope without leaking out-of-scope existence", async () => {
  // Admin sees full tree with exact subtree counts.
  const adminRes = await runTurn(admin, "dept-admin", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", {}),
  ]);
  const adminTree = parseToolResult<{
    found: boolean;
    totalDepartments: number;
    totalUsers: number;
    departments: Array<{
      id: number;
      parentId: number | null;
      name: string;
      depth: number;
      directUserCount: number;
      subtreeUserCount: number;
    }>;
  }>(adminRes.toolMessages);
  expect(adminTree.found).toBe(true);
  const alphaAdmin = adminTree.departments.find((d) => d.id === alphaDeptId)!;
  expect(alphaAdmin.directUserCount).toBe(3); // alpha_dept_user, alpha_subtree_user, self_dept_user
  expect(alphaAdmin.subtreeUserCount).toBe(4); // + alpha_child_user
  expect(alphaAdmin).not.toHaveProperty("path");

  // DEPT user sees ONLY alpha, parentId masked to null, no sibling or child.
  const deptRes = await runTurn(deptOnlyUser, "dept-only", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", {}),
  ]);
  const deptTree = parseToolResult<typeof adminTree>(deptRes.toolMessages);
  expect(deptTree.departments.map((d) => d.id)).toEqual([alphaDeptId]);
  expect(deptTree.departments[0]!.parentId).toBeNull();
  expect(deptTree.departments[0]!.depth).toBe(0);
  expect(deptTree.departments[0]!.directUserCount).toBe(3);
  expect(deptTree.departments[0]!.subtreeUserCount).toBe(3);

  // DEPT_AND_CHILD user sees alpha + alpha-child, NOT beta or root.
  const subtreeRes = await runTurn(deptSubtreeUser, "dept-subtree", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", {}),
  ]);
  const subtreeTree = parseToolResult<typeof adminTree>(subtreeRes.toolMessages);
  expect(subtreeTree.departments.map((d) => d.id).sort((a, b) => a - b)).toEqual(
    [alphaDeptId, alphaChildDeptId].sort((a, b) => a - b),
  );
  const alphaSub = subtreeTree.departments.find((d) => d.id === alphaDeptId)!;
  expect(alphaSub.parentId).toBeNull();
  expect(alphaSub.subtreeUserCount).toBe(4);

  // CUSTOM user sees ONLY beta.
  const customRes = await runTurn(customDeptUser, "dept-custom", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", {}),
  ]);
  const customTree = parseToolResult<typeof adminTree>(customRes.toolMessages);
  expect(customTree.departments.map((d) => d.id)).toEqual([betaDeptId]);

  // SELF keeps the home Department without granting access to other Users.
  const selfRes = await runTurn(selfDeptUser, "dept-self", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", {}),
  ]);
  const selfTree = parseToolResult<typeof adminTree>(selfRes.toolMessages);
  expect(selfTree).toMatchObject({
    found: true,
    totalDepartments: 1,
    totalUsers: 0,
    departments: [{ id: alphaDeptId, parentId: null, depth: 0 }],
  });

  // Out-of-scope deptId response matches non-existent deptId identically (no existence leak).
  const outOfScopeRes = await runTurn(deptOnlyUser, "dept-oos", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", { deptId: betaDeptId }),
  ]);
  const missingRes = await runTurn(deptOnlyUser, "dept-missing", [
    discover(["getDepartmentTree"]),
    call("getDepartmentTree", { deptId: 999999 }),
  ]);
  const oos = parseToolResult<typeof adminTree>(outOfScopeRes.toolMessages);
  const missing = parseToolResult<typeof adminTree>(missingRes.toolMessages);
  expect(oos).toEqual({ found: false, totalDepartments: 0, totalUsers: 0, departments: [] });
  expect(oos).toEqual(missing);
});

it("lists, inspects, and diffs Roles exclusively for Users with SYSTEM_ROLE_LIST", async () => {
  const res = await runTurn(roleReader, "roles-read", [
    discover(["listRoles", "getRole", "compareRoles", "searchAuditLogs"]),
    call("listRoles", { keyword: "diff_" }),
    call("getRole", { code: "diff_left" }),
    call("compareRoles", { leftRoleId: leftRoleId, rightRoleId: rightRoleId }),
  ]);
  // Role reader must NOT discover audit log tools.
  expect(res.systemHints.join("")).not.toContain("searchAuditLogs");
  const discovered = parseToolResult<{ tools: Array<{ name: string }> }>(res.toolMessages, 0);
  expect(discovered.tools.map((t) => t.name)).toEqual(["listRoles", "getRole", "compareRoles"]);

  const list = parseToolResult<{ items: Array<{ code: string }> }>(res.toolMessages, 1);
  expect(list.items.map((r) => r.code)).toEqual(["diff_left", "diff_right"]);

  const detail = parseToolResult<{
    found: boolean;
    role: { code: string; permissionCodes: string[] };
  }>(res.toolMessages, 2);
  expect(detail.found).toBe(true);
  expect(detail.role.code).toBe("diff_left");
  expect(detail.role.permissionCodes).toContain(PERMISSIONS.SYSTEM_DEPT_LIST);

  const diff = parseToolResult<{
    found: boolean;
    dataScopeChanged: boolean;
    statusChanged: boolean;
    onlyInLeft: string[];
    onlyInRight: string[];
    commonCount: number;
    customDeptDiff: { onlyInLeft: number[]; onlyInRight: number[] };
  }>(res.toolMessages, 3);
  expect(diff).toMatchObject({
    found: true,
    dataScopeChanged: true,
    statusChanged: false,
    onlyInLeft: [PERMISSIONS.SYSTEM_DEPT_LIST],
    onlyInRight: [PERMISSIONS.SYSTEM_ROLE_CREATE],
    commonCount: 2,
    customDeptDiff: { onlyInLeft: [], onlyInRight: [betaDeptId] },
  });
});

it("searches Audit Logs and Login Logs honoring request Time Zone and stripping sensitive fields", async () => {
  // 2026-06-15T16:30:00Z falls inside 2026-06-16 in Asia/Shanghai, NOT in UTC.
  const shanghaiAudit = await runTurn(
    admin,
    "audit-shanghai",
    [
      discover(["searchAuditLogs"]),
      call("searchAuditLogs", {
        startAt: "2026-06-16",
        endAt: "2026-06-16",
        module: "system:user",
        actor: "chat_only",
        status: "success",
      }),
    ],
    { "x-timezone": "Asia/Shanghai" },
  );
  const shanghaiAuditText = shanghaiAudit.toolMessages.at(-1)!;
  expect(shanghaiAuditText).not.toMatch(
    /raw-body-password-secret|do-not-leak|query-secret-xyz|sk-1234567890|sensitive-session-id-999|sensitive-apikey-id-888/,
  );
  const shanghaiAuditResult = parseToolResult<{
    timezone: string;
    total: number;
    summary: { success: number; failure: number };
    items: Array<{ action: string; path: string; outcome: string; hasDiff: boolean }>;
  }>(shanghaiAudit.toolMessages);
  expect(shanghaiAuditResult.timezone).toBe("Asia/Shanghai");
  expect(shanghaiAuditResult.total).toBe(1);
  expect(shanghaiAuditResult.summary).toEqual({ success: 1, failure: 0 });
  expect(shanghaiAuditResult.items[0]).toMatchObject({
    action: "system:user:update",
    path: "/api/users/123",
    outcome: "success",
    hasDiff: true,
  });
  expect(shanghaiAuditResult.items[0]).not.toHaveProperty("payload");
  expect(shanghaiAuditResult.items[0]).not.toHaveProperty("sessionId");
  expect(shanghaiAuditResult.items[0]).not.toHaveProperty("apiKeyId");

  const utcAudit = await runTurn(
    admin,
    "audit-utc",
    [
      discover(["searchAuditLogs"]),
      call("searchAuditLogs", {
        startAt: "2026-06-16",
        endAt: "2026-06-16",
        module: "system:user",
        actor: "chat_only",
      }),
    ],
    { "x-timezone": "UTC" },
  );
  expect(parseToolResult<{ total: number }>(utcAudit.toolMessages).total).toBe(0);

  // Login log Time Zone & redaction
  const shanghaiLogin = await runTurn(
    admin,
    "login-shanghai",
    [
      discover(["searchLoginLogs"]),
      call("searchLoginLogs", {
        startAt: "2026-06-16",
        endAt: "2026-06-16",
        actor: "chat_only",
        status: "failure",
      }),
    ],
    { "x-timezone": "Asia/Shanghai" },
  );
  const loginRaw = shanghaiLogin.toolMessages.at(-1)!;
  expect(loginRaw).not.toMatch(/login-secret-token-abc|verysecretbearer|sk-ua-secret-99999/);
  const loginResult = parseToolResult<{
    timezone: string;
    total: number;
    summary: { success: number; failure: number };
    items: Array<{ status: string; failReason: string | null }>;
  }>(shanghaiLogin.toolMessages);
  expect(loginResult.timezone).toBe("Asia/Shanghai");
  expect(loginResult.total).toBe(1);
  expect(loginResult.summary).toEqual({ success: 0, failure: 1 });
  expect(loginResult.items[0]!.failReason).toContain("[REDACTED]");

  const utcLogin = await runTurn(
    admin,
    "login-utc",
    [
      discover(["searchLoginLogs"]),
      call("searchLoginLogs", {
        startAt: "2026-06-16",
        endAt: "2026-06-16",
        actor: "chat_only",
      }),
    ],
    { "x-timezone": "UTC" },
  );
  expect(parseToolResult<{ total: number }>(utcLogin.toolMessages).total).toBe(0);
});

it("reads only registered System Settings and never exposes secrets or invalid raw values", async () => {
  const res = await runTurn(admin, "settings-read", [
    discover(["getSystemSettings"]),
    call("getSystemSettings", {
      keys: ["sys.name", "sys.export.maxRows", "smtp.password", "agent.allowSessionModelOverride"],
    }),
  ]);
  const raw = res.toolMessages.at(-1)!;
  expect(raw).not.toContain("super-secret-smtp-password-never-expose");
  expect(raw).not.toContain("invalid-secret-raw-override-xyz");
  expect(raw).not.toContain("smtp.password");

  const parsed = parseToolResult<{
    items: Array<{ key: string; source: string; value: unknown }>;
  }>(res.toolMessages);
  expect(parsed.items).toEqual([
    expect.objectContaining({ key: "sys.name", source: "config", value: "Tenson Ops" }),
    expect.objectContaining({ key: "sys.export.maxRows", source: "invalid", value: null }),
  ]);
});

it("blocks Impersonation Sessions at both HTTP policy and tool handler layers", async () => {
  const operator = await h.signIn("admin", "Admin123!");
  const impersonated = operator.applyResponse(
    await operator.json(`/api/users/${chatOnlyUserId}/impersonate`, "POST"),
  );
  expect(impersonated.status).toBe(200);

  const response = await operator.json(chatPath, "POST", {
    threadId: "imp-blocked",
    runId: "run-imp-blocked",
    context: [],
    tools: [],
    state: {},
    messages: [{ role: "user", id: crypto.randomUUID(), content: "List roles" }],
  });
  expect(response.status).toBe(403);

  const { tools } = systemReadonlyTools({
    db: h.db,
    authzService: h.authzService,
    configValues: undefined as never,
    enableDemoModules: false,
  } as never);
  const deptTool = tools.find((entry) => entry.tool.name === "getDepartmentTree")!;
  await expect(
    deptTool.tool.execute?.({}, {
      toolCallId: "tc-imp",
      context: {
        userId: h.seeded!.superAdminUserId,
        deptId: rootDeptId,
        deptName: "Root",
        deptPath: String(rootDeptId),
        isSuperAdmin: true,
        roleIds: [],
        roleCodes: [],
        permissions: [PERMISSIONS.SYSTEM_DEPT_LIST],
        dataScopes: [],
        impersonatedBy: "other-admin",
      },
    } as never),
  ).rejects.toThrow();
});
