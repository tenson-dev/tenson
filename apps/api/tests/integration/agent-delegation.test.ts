import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, type DelegationTrace } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { publishBindings } from "../support/agent-definition";
import { agentTurn } from "../support/agent-turn";
import { createApiTestHarness, type ApiTestHarness, type TestSession } from "../support/harness";

const definitions = "/api/agents/definitions";
const table = schema.agentDefinitions;
let h: ApiTestHarness;
let admin: TestSession;
let analyst: TestSession;
let userId: string;
let deptId: number;
let otherRole: number;

const requests: { model: string; messages: unknown[]; tools?: { function: { name: string } }[] }[] =
  [];
type Step = string | 503 | { name: string; args: unknown; before?: () => Promise<void> };
let steps: Step[] = [];
const call = (
  name: string,
  args: unknown = { task: "Private delegated question" },
  before?: () => Promise<void>,
) => ({ name, args, before });
async function respond(req: IncomingMessage, res: ServerResponse) {
  let body = "";
  req.setEncoding("utf8");
  for await (const part of req) body += part;
  const request = JSON.parse(body) as (typeof requests)[number];
  requests.push(request);
  const step = steps.shift() ?? "Unexpected model call";
  if (step === 503) {
    res.writeHead(503).end("private upstream error");
    return;
  }
  if (typeof step !== "string") await step.before?.();
  const delta =
    typeof step === "string"
      ? { content: step }
      : {
          tool_calls: [
            {
              index: 0,
              id: "call_" + requests.length,
              type: "function",
              function: { name: step.name, arguments: JSON.stringify(step.args) },
            },
          ],
        };
  const chunk = {
    id: "chatcmpl_" + requests.length,
    model: request.model,
    created: 1,
    object: "chat.completion.chunk",
  };
  const send = (data: unknown) => res.write("data: " + JSON.stringify(data) + "\n\n");
  res.setHeader("content-type", "text/event-stream");
  send({
    ...chunk,
    choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }],
  });
  send({
    ...chunk,
    choices: [
      { index: 0, delta: {}, finish_reason: typeof step === "string" ? "stop" : "tool_calls" },
    ],
    usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
  });
  res.end("data: [DONE]\n\n");
}
const server = createServer((req, res) => {
  void respond(req, res).catch((err: Error) => res.destroy(err));
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = "127.0.0.1:" + (server.address() as AddressInfo).port;
  h = await createApiTestHarness({
    seed: true,
    agent: { mcpAllowedHosts: ["127.0.0.1:1"] },
    rateLimit: { mutation: { windowMs: 60_000, max: 150 } },
    modelAllowedHosts: [host],
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  admin = await h.signIn("admin", "Admin123!");
  const model = await admin.json("/api/agents/models", "POST", {
    name: "delegate-model",
    displayName: "Delegation",
    type: "llm",
    enabled: true,
    inputPricePerMillion: 250000,
    outputPricePerMillion: 1500000,
    connection: {
      name: "Local",
      provider: "custom",
      baseUrl: "http://" + host + "/v1",
      accountId: "",
      gatewayId: "",
      apiKey: "test-only",
    },
  });
  expect(model.status).toBe(201);
  expect(
    (
      await admin.json("/api/agents/settings/scenes", "PUT", {
        chat: {
          modelId: ((await model.json()) as { id: string }).id,
          api: "chat-completions",
          reasoningEffort: null,
        },
        memory: null,
        evaluation: null,
        knowledge: null,
        attachmentTranscriptionModelId: null,
      })
    ).status,
  ).toBe(200);
  const role = async (code: string, permissionCodes: string[]) => {
    const response = await admin.json("/api/roles", "POST", {
      name: code,
      code,
      dataScope: DATA_SCOPES.DEPT,
      permissionCodes,
    });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: number }).id;
  };
  const id = await role("analyst", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_DEFINITION_LIST,
    PERMISSIONS.AGENT_DEFINITION_CREATE,
    PERMISSIONS.AGENT_DEFINITION_UPDATE,
    PERMISSIONS.AGENT_DEFINITION_DELETE,
    PERMISSIONS.SYSTEM_DEPT_LIST,
    PERMISSIONS.AGENT_RUN_LIST,
  ]);
  otherRole = await role("other", [PERMISSIONS.AGENT_CHAT]);
  const dept = await admin.json("/api/departments", "POST", {
    name: "Scoped Department",
    parentId: h.seeded!.rootDepartment.id,
  });
  deptId = ((await dept.json()) as { id: number }).id;
  const user = await h.createUser({
    name: "Analyst",
    username: "analyst",
    email: "analyst@example.com",
    password: "Password123!",
    deptId,
  });
  userId = user.id;
  expect((await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [id] })).status).toBe(200);
  analyst = await h.signIn("analyst", "Password123!");
});
afterAll(async () => {
  await h?.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const fields = {
  description: "",
  systemPrompt: "Internal playbook",
  status: "active",
  modelConfig: null,
  tools: [],
  skillIds: [],
  knowledgeBaseIds: [],
  mcpServerIds: [],
  departmentAuditSkill: false,
  allowedRoleIds: [],
  delegateAgentSlugs: [],
  maxDelegationDepth: 2,
  maxDelegationsPerRun: 5,
};
async function create(slug: string, extra: Record<string, unknown> = {}) {
  const response = await admin.json(definitions, "POST", { ...fields, name: slug, slug, ...extra });
  expect(response.status).toBe(201);
}
function update(slug: string, delegateAgentSlugs: string[], extra: Record<string, unknown> = {}) {
  return admin.json(definitions + "/" + slug, "PUT", {
    ...fields,
    name: slug,
    delegateAgentSlugs,
    ...extra,
  });
}
async function run(slug: string, script: Step[], session = analyst) {
  requests.length = 0;
  steps = [...script];
  const runId = crypto.randomUUID();
  const response = await session.json(
    `/api/agents/${slug}/chat`,
    "POST",
    agentTurn("t-" + runId, runId),
  );
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain("RUN_FINISHED");
  expect(stream).not.toContain("RUN_ERROR");
  const [row] = await h.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.runId, runId));
  const delegations = (row!.details as { delegations: DelegationTrace[] }).delegations;
  expect(row!.status).toBe("completed");
  return { stream, delegations, runId, traceId: row!.traceId };
}

it("protects the complete delegation graph, validates limits and preserves historical edges", async () => {
  await create("c");
  await create("b", { delegateAgentSlugs: ["c"] });
  await create("a", { delegateAgentSlugs: ["b"] });
  for (const target of ["c", "b", "a"]) {
    const res = await update("c", [target]);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ messageKey: "errors.agentDelegationCycle" });
  }
  await create("off", { status: "disabled" });
  for (const slugs of [["off"], ["missing"], ["b", "b"]])
    expect((await update("a", slugs)).status).toBe(400);
  for (const invalid of [
    { maxDelegationDepth: 0 },
    { maxDelegationDepth: 6 },
    { maxDelegationsPerRun: 0 },
    { maxDelegationsPerRun: 21 },
  ])
    expect((await update("a", [], invalid)).status).toBe(400);
  expect((await update("copilot", ["b"], { name: "Copilot" })).status).toBe(200);
  expect((await update("copilot", ["b"])).status).toBe(409);
  expect((await admin.request(definitions + "/b", { method: "DELETE" })).status).toBe(200);
  expect((await update("a", ["b"])).status).toBe(400);
  const rows = await h.db.select().from(schema.agentDefinitionVersions);
  expect(rows.some((r) => r.delegateAgentSlugs.includes("b"))).toBe(true);
  const audit = await h.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.action, PERMISSIONS.AGENT_DEFINITION_UPDATE));
  expect(audit.map((r) => r.payload)).toContainEqual(
    expect.objectContaining({
      after: expect.objectContaining({
        delegateAgentSlugs: ["b"],
        maxDelegationDepth: 2,
        maxDelegationsPerRun: 5,
      }),
    }),
  );
  expect(JSON.stringify(audit)).not.toContain(fields.systemPrompt);
  const concurrent = await Promise.all([update("a", ["c"]), update("c", ["a"])]);
  expect(concurrent.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
});

it("revalidates historical delegates against the live graph and current status", async () => {
  await create("historical-child");
  await create("historical-parent", { delegateAgentSlugs: ["historical-child"] });
  expect((await update("historical-parent", [])).status).toBe(200);
  const rollback = () =>
    admin.json(definitions + "/historical-parent/rollback", "POST", { versionNumber: 1 });
  expect((await update("historical-child", ["historical-parent"])).status).toBe(200);
  const cycle = await rollback();
  expect(cycle.status).toBe(409);
  expect(await cycle.json()).toMatchObject({ details: [{ field: "delegateAgentSlugs" }] });
  expect((await update("historical-child", [], { status: "disabled" })).status).toBe(200);
  const disabled = await rollback();
  expect(disabled.status).toBe(409);
  expect(await disabled.json()).toMatchObject({
    details: [{ field: "delegateAgentSlugs", reference: "historical-child" }],
  });
  expect((await update("historical-child", [])).status).toBe(200);
  expect(await (await rollback()).json()).toMatchObject({
    publishedVersion: { versionNumber: 3, rolledBackFromVersion: 1 },
  });
});

it("filters options and rejects Role, built-in, packaged and managed Agent Skill and MCP Tool Source overreach", async () => {
  const requiredPermissions = [PERMISSIONS.SYSTEM_ROLE_LIST];
  const resource = { slug: "restricted", name: "Restricted", requiredPermissions };
  const skill = await admin.json("/api/agents/skills", "POST", {
    ...resource,
    description: "Private",
    contentMd: "Private",
    status: "active",
  });
  const mcp = await admin.json("/api/agents/mcp-servers", "POST", {
    ...resource,
    status: "active",
    url: "http://127.0.0.1:1/mcp",
    transport: "http",
  });
  expect(skill.status).toBe(201);
  expect(mcp.status).toBe(201);
  const bindings = {
    "via-role": { allowedRoleIds: [otherRole] },
    "via-tools": { tools: ["listRoles"] },
    "via-audit": { departmentAuditSkill: true },
    "via-skill": { skillIds: [((await skill.json()) as { id: number }).id] },
    "via-mcp": { mcpServerIds: [((await mcp.json()) as { id: number }).id] },
  };
  await create("eligible", { tools: ["getDepartmentTree"] });
  for (const [slug, extra] of Object.entries(bindings)) {
    await create(slug, extra);
    expect(
      (
        await analyst.json(definitions, "POST", {
          ...fields,
          slug: "parent",
          name: "Parent",
          delegateAgentSlugs: [slug],
        })
      ).status,
    ).toBe(403);
  }
  const options = (await (await analyst.request(definitions + "/options")).json()) as {
    agents: { slug: string }[];
  };
  expect(options.agents.map((r) => r.slug)).toContain("eligible");
  for (const slug of Object.keys(bindings))
    expect(options.agents.map((r) => r.slug)).not.toContain(slug);
});

it.each(["role-restricted", "privileged"])(
  "protects a %s delegate during parent updates and deletion until disabled",
  async (slug) => {
    const scope =
      slug === "role-restricted" ? { allowedRoleIds: [otherRole] } : { tools: ["listRoles"] };
    await create(slug, scope);
    const name = slug + "-parent";
    await create(name, { delegateAgentSlugs: [slug] });
    const path = definitions + "/" + name;
    const detach = () => analyst.json(path, "PUT", { ...fields, name });
    const remove = () => analyst.request(path, { method: "DELETE" });
    expect((await detach()).status).toBe(403);
    expect((await remove()).status).toBe(403);
    expect((await update(slug, [], { ...scope, status: "disabled" })).status).toBe(200);
    expect((await detach()).status).toBe(200);
    expect((await remove()).status).toBe(200);
  },
);

it("inherits the requesting User's Authorization Snapshot, Data Scope and AI Metering through a read-only tool", async () => {
  await create("specialist", {
    name: "Department specialist",
    tools: ["getDepartmentTree", "listRoles", "updateUserStatus", "exportBannedUsers"],
    systemPrompt: "Department specialist instructions",
  });
  await create("manager", { delegateAgentSlugs: ["specialist"] });
  const { stream, delegations, runId, traceId } = await run("manager", [
    call("delegate_specialist"),
    call("__lazy__tool__discovery__", { toolNames: ["getDepartmentTree"] }),
    call("getDepartmentTree", {}),
    "Scoped response",
    "Final response",
  ]);
  expect(requests[0]?.tools?.map((t) => t.function.name)).toContain("delegate_specialist");
  expect(JSON.stringify(requests[1])).toContain("Department specialist instructions");
  expect(JSON.stringify(requests[1])).not.toMatch(/listRoles|updateUserStatus|exportBannedUsers/);
  expect(JSON.stringify(requests[3]?.messages)).toContain("Scoped Department");
  expect(requests[3]?.messages.at(-1)).toMatchObject({
    content: expect.stringContaining('"totalDepartments":1'),
  });
  expect(JSON.stringify(requests[4])).toContain("Scoped response");
  expect(stream).toContain("Department specialist");
  expect(delegations).toEqual([
    {
      slug: "specialist",
      name: "Department specialist",
      definitionVersionNumber: 1,
      definitionVersionId: expect.any(Number),
      modelId: expect.any(String),
      depth: 1,
      parentSlug: "manager",
      status: "completed",
      durationMs: expect.any(Number),
    },
  ]);
  const history = await analyst.request("/api/agents/manager/chat?threadId=t-" + runId);
  expect(await history.text()).toContain('"delegations":');
  const detail = await analyst.request("/api/agent/runs/" + runId);
  expect(detail.status).toBe(200);
  const dto = await detail.json();
  expect(dto).toMatchObject({ delegations });
  expect(JSON.stringify(dto)).not.toMatch(
    /Private delegated question|instructions|Scoped response/,
  );
  await expect
    .poll(
      async () =>
        (await h.db.select().from(schema.usageEvents)).filter(
          (e) => e.traceId === traceId && e.agentId === "specialist",
        ),
      { timeout: 15000 },
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId, deptId, metricCode: "ai.requests", quantity: 1n }),
        expect.objectContaining({
          userId,
          deptId,
          metricCode: "ai.tokens",
          quantity: 10n,
          estimatedCostMicroUsd: 10n,
        }),
      ]),
    );
});

it("does not advertise or execute disabled and Role-restricted delegates, even when guessed", async () => {
  await create("hidden", { allowedRoleIds: [otherRole] });
  await create("retired");
  await create("filtered", { delegateAgentSlugs: ["hidden", "retired"] });
  expect((await update("retired", [], { status: "disabled" })).status).toBe(200);
  for (const name of ["delegate_hidden", "delegate_retired"]) {
    const { stream, delegations } = await run("filtered", [call(name)]);
    expect(JSON.stringify(requests[0])).not.toContain("delegate_");
    expect(stream).not.toMatch(/delegate_hidden|delegate_retired/);
    expect(requests).toHaveLength(1);
    expect(delegations).toEqual([
      expect.objectContaining({
        slug: null,
        name: null,
        status: "blocked",
        reason: "DELEGATION_FORBIDDEN",
      }),
    ]);
  }
});

it.each([
  ["depth", { maxDelegationDepth: 1 }, "DELEGATION_DEPTH_EXCEEDED"],
  ["count", { maxDelegationsPerRun: 1 }, "DELEGATION_LIMIT_EXCEEDED"],
] as const)("blocks nested calls beyond the shared %s limit", async (label, limits, reason) => {
  await create(label + "-leaf");
  await create(label + "-child", { delegateAgentSlugs: [label + "-leaf"] });
  await create(label, { delegateAgentSlugs: [label + "-child"], ...limits });
  const { stream, delegations } = await run(label, [
    call("delegate_" + label + "_child"),
    call("delegate_" + label + "_leaf"),
    "Child done",
    "Finished",
  ]);
  expect(requests).toHaveLength(4);
  expect(JSON.stringify(requests[2])).toContain(reason);
  expect(stream).toContain(reason);
  expect(delegations).toMatchObject([
    { status: "completed" },
    { parentSlug: label + "-child", depth: 2, status: "blocked", reason },
  ]);
});

it("detects an ancestor added mid-run without advertising it or starting another model", async () => {
  await create("nested");
  await create("origin", { delegateAgentSlugs: ["nested"] });
  const { delegations } = await run("origin", [
    call("delegate_nested", { task: "Review" }, async () => {
      // Manufacture an invalid publication outside the API without modifying the original version.
      const versions = schema.agentDefinitionVersions;
      const [previous] = await h.db
        .select({ version: versions })
        .from(table)
        .innerJoin(versions, eq(versions.id, table.publishedVersionId))
        .where(eq(table.slug, "nested"));
      const { id: _id, createdAt: _created, ...config } = previous!.version;
      const [next] = await h.db
        .insert(versions)
        .values({
          ...config,
          versionNumber: config.versionNumber + 1,
          delegateAgentSlugs: ["origin"],
        })
        .returning();
      await h.db
        .update(table)
        .set({ publishedVersionId: next!.id })
        .where(eq(table.slug, "nested"));
    }),
    call("delegate_origin"),
    "Finished",
  ]);
  expect(JSON.stringify(requests[1])).not.toContain("delegate_origin");
  expect(JSON.stringify(requests[2])).toContain("DELEGATION_CYCLE_DETECTED");
  expect(delegations[1]).toMatchObject({
    depth: 2,
    status: "blocked",
    reason: "DELEGATION_CYCLE_DETECTED",
  });
  await update("nested", []);
});

it("rejects access revoked during inference and keeps the guessed name out of the trace", async () => {
  await create("private");
  await create("live", { delegateAgentSlugs: ["private"] });
  const { delegations } = await run("live", [
    call("delegate_private", { task: "Check" }, async () => {
      await update("private", [], { allowedRoleIds: [otherRole] });
    }),
    "Finished",
  ]);
  expect(requests).toHaveLength(2);
  expect(delegations).toMatchObject([
    { name: null, slug: null, status: "blocked", reason: "DELEGATION_FORBIDDEN" },
  ]);
});

it("shares the counter across siblings and avoids collisions for long slugs", async () => {
  const slug = "a".repeat(64);
  await create(slug);
  await create("first");
  await create("siblings", { delegateAgentSlugs: ["first", slug], maxDelegationsPerRun: 1 });
  const [long] = await h.db.select().from(table).where(eq(table.slug, slug));
  const name = "delegate__" + long!.id;
  const { delegations } = await run("siblings", [
    call("delegate_first"),
    "First answer",
    call(name),
    "Finished",
  ]);
  expect(requests[0]?.tools?.map((t) => t.function.name)).toContain(name);
  expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  expect(delegations).toMatchObject([
    { slug: "first", status: "completed" },
    { slug, status: "blocked", reason: "DELEGATION_LIMIT_EXCEEDED" },
  ]);
});

it("does not expose approval, export or client tools even to a delegated Super Admin", async () => {
  await create("reader", {
    tools: ["updateUserStatus", "exportBannedUsers", "openUsers", "countMyConversations"],
  });
  await create("reviewer", { delegateAgentSlugs: ["reader"] });
  const { runId } = await run(
    "reviewer",
    [call("delegate_reader"), "Read only", "Finished"],
    admin,
  );
  expect(requests[1]?.tools?.map((tool) => tool.function.name)).toEqual(["countMyConversations"]);
  expect((await analyst.request("/api/agent/runs/" + runId)).status).toBe(404);
});

it("enforces the User's AI Metering quota before contacting a subagent model", async ({
  onTestFinished,
}) => {
  await create("capped");
  await create("quota", { delegateAgentSlugs: ["capped"] });
  const path = "/api/metering/quotas";
  const response = await admin.json(path, "POST", {
    scopeType: "user",
    scopeId: userId,
    metricCode: "ai.requests",
    period: "day",
    limit: 1,
  });
  expect(response.status).toBe(201);
  const { id } = (await response.json()) as { id: number };
  onTestFinished(async () => {
    await admin.request(path + "/" + id, { method: "DELETE" });
  });
  const { delegations } = await run("quota", [call("delegate_capped"), "Finished"]);
  expect(requests).toHaveLength(2);
  expect(JSON.stringify(requests[1])).toContain("DELEGATION_QUOTA_EXCEEDED");
  expect(delegations).toMatchObject([
    { slug: "capped", status: "blocked", reason: "DELEGATION_QUOTA_EXCEEDED" },
  ]);
});

it("redacts failed child model responses and continues the original Agent Run", async () => {
  await create("failure");
  await create("recovery", { delegateAgentSlugs: ["failure"] });
  const { stream, delegations } = await run("recovery", [
    call("delegate_failure"),
    503,
    "Finished",
  ]);
  expect(stream).not.toContain("private upstream error");
  expect(JSON.stringify(requests[2])).toContain("DELEGATION_FAILED");
  expect(delegations).toMatchObject([
    { slug: "failure", status: "failed", reason: "DELEGATION_FAILED" },
  ]);
});

it("filters bound Agent Skills and loads only the authorized procedure", async () => {
  await create("expert");
  await create("planner", { delegateAgentSlugs: ["expert"] });
  for (const [slug, permission] of [
    ["procedure", PERMISSIONS.SYSTEM_DEPT_LIST],
    ["secret", PERMISSIONS.SYSTEM_ROLE_LIST],
  ] as const) {
    const res = await admin.json("/api/agents/skills", "POST", {
      slug,
      name: slug,
      description: slug + " instructions",
      contentMd: slug + " body",
      requiredPermissions: [permission],
      status: "active",
    });
    expect(res.status).toBe(201);
  }
  await publishBindings(admin, "skillIds", ["procedure", "secret"], "expert");
  await run("planner", [
    call("delegate_expert"),
    call("load_skill", { name: "procedure" }),
    "Done",
    "Finished",
  ]);
  expect(JSON.stringify(requests[0])).not.toContain("procedure instructions");
  expect(JSON.stringify(requests[1])).toContain("procedure instructions");
  expect(JSON.stringify(requests[1])).not.toContain("secret instructions");
  expect(JSON.stringify(requests[2])).toContain("procedure body");
});

it("preserves nested traces in call order and never exposes a filtered sibling to the model", async () => {
  await create("leaf");
  await create("invisible", { allowedRoleIds: [otherRole] });
  await create("branch", { delegateAgentSlugs: ["leaf", "invisible"] });
  await create("tree", { delegateAgentSlugs: ["branch"] });
  const { stream, delegations } = await run("tree", [
    call("delegate_branch"),
    call("delegate_invisible"),
    call("delegate_leaf"),
    "Leaf answer",
    "Branch answer",
    "Final answer",
  ]);
  expect(JSON.stringify(requests[1])).not.toContain("delegate_invisible");
  expect(JSON.stringify(requests[2])).toContain("DELEGATION_FORBIDDEN");
  expect(JSON.stringify(requests[4])).toContain("Leaf answer");
  expect(stream).not.toMatch(/invisible|Leaf answer/);
  expect(delegations).toMatchObject([
    { slug: "branch", depth: 1, status: "completed" },
    { slug: null, depth: 2, parentSlug: "branch", reason: "DELEGATION_FORBIDDEN" },
    { slug: "leaf", depth: 2, parentSlug: "branch", status: "completed" },
  ]);
});

it("orders two levels of delegated tools on a single parent Run", async () => {
  await create("deep-reader", { tools: ["getDepartmentTree"] });
  await create("middle", { delegateAgentSlugs: ["deep-reader"] });
  await create("root-agent", { delegateAgentSlugs: ["middle"] });
  const { runId, delegations } = await run("root-agent", [
    call("delegate_middle"),
    call("delegate_deep_reader"),
    call("__lazy__tool__discovery__", { toolNames: ["getDepartmentTree"] }),
    call("getDepartmentTree", {}),
    "Leaf answer",
    "Middle answer",
    "Done",
  ]);
  expect(delegations).toMatchObject([
    { slug: "middle", definitionVersionNumber: 1 },
    { slug: "deep-reader", definitionVersionNumber: 1 },
  ]);
  expect(
    await h.db.$count(schema.agentRuns, eq(schema.agentRuns.originThreadId, "t-" + runId)),
  ).toBe(1);
  const detail = await (await analyst.request("/api/agent/runs/" + runId)).json();
  expect(detail).toMatchObject({
    toolCalls: [
      { sequence: 1, kind: "delegation", agentSlug: "root-agent", delegationPath: [] },
      { sequence: 2, kind: "delegation", agentSlug: "middle", delegationPath: ["middle"] },
      { sequence: 3, agentSlug: "deep-reader", delegationPath: ["middle", "deep-reader"] },
      {
        sequence: 4,
        kind: "builtin",
        toolName: "getDepartmentTree",
        agentSlug: "deep-reader",
        delegationPath: ["middle", "deep-reader"],
        definitionVersionNumber: 1,
      },
    ],
  });
  expect(JSON.stringify(detail)).not.toMatch(
    /Private delegated question|Leaf answer|Middle answer/,
  );
});
