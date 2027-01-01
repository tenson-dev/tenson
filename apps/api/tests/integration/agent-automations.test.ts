import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import type { MailMessage, MailNotificationAdapter } from "../../src/lib/infra/mail";
import { agentTurn } from "../support/agent-turn";
import {
  waitForCondition,
  createTestSession,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

const adapter = fakeText();
const emails: MailMessage[] = [];
let acceptMail = true;
let rejectedSubject: string | undefined;
const mail: MailNotificationAdapter = {
  provider: "smtp",
  get degraded() {
    return !acceptMail;
  },
  async sendMail(message) {
    if (message.subject === rejectedSubject) throw new Error(message.text);
    emails.push(message);
    return { delivered: true, degraded: false, provider: "smtp" };
  },
};
const base = "/api/agent/automations";
const runs = "/api/agent/runs";
const rule = {
  name: "Daily report",
  timezone: "Asia/Shanghai",
  cronExpression: "0 9 * * *",
  status: "paused",
};
let h: ApiTestHarness;
let admin: TestSession;

let user: { id: string };
let operator: TestSession;
const payload = () => ({
  agentSlug: "copilot",
  prompt: "Summarize token=private-value",
});
const personalPermissions = [
  PERMISSIONS.AGENT_CHAT,
  PERMISSIONS.SYSTEM_NOTICE_CREATE,
  PERMISSIONS.SYSTEM_NOTICE_LIST,
  PERMISSIONS.SYSTEM_USER_LIST,
];
async function role(code: string, permissionCodes: string[]) {
  const response = await admin.json("/api/roles", "POST", {
    code,
    name: code,
    dataScope: DATA_SCOPES.ALL,
    permissionCodes,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
}

beforeAll(async () => {
  const modelHost = "127.0.0.1:9090";
  h = await createApiTestHarness({
    seed: true,
    modelAllowedHosts: [modelHost],
    rateLimit: { mutation: { max: 120, windowMs: 60000 } },
    mail,
    notifications: { now: () => new Date("2026-01-01T15:59:58Z") },
    agent: { adapter },
  });
  admin = await h.signIn("admin", "Admin123!");
  const missing = await admin.json(base, "POST", {
    ...rule,
    ...payload(),
    name: "No model",
    status: "enabled",
  });
  expect(missing.status).toBe(409);
  const model = await admin.json("/api/agents/models", "POST", {
    name: "test-chat",
    displayName: "Test",
    type: "llm",
    enabled: true,
    supportsVision: false,
    connection: {
      name: "Test",
      provider: "custom",
      baseUrl: `http://${modelHost}/v1`,
      accountId: "",
      gatewayId: "",
      apiKey: "test-only",
    },
  });
  expect(model.status, await model.clone().text()).toBe(201);
  const { id: modelId } = (await model.json()) as { id: string };
  expect(
    (
      await admin.json("/api/agents/settings/scenes", "PUT", {
        chat: { modelId, api: "chat-completions", reasoningEffort: null },
        memory: null,
        evaluation: null,
        knowledge: null,
        attachmentTranscriptionModelId: null,
      })
    ).status,
  ).toBe(200);
  user = await h.createUser({
    username: "scheduler",
    name: "Scheduler",
    email: "scheduler@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const roleId = await role("scheduler", [
    ...personalPermissions,
    PERMISSIONS.AGENT_AUTOMATION_LIST,
    PERMISSIONS.AGENT_AUTOMATION_CREATE,
    PERMISSIONS.AGENT_AUTOMATION_UPDATE,
    PERMISSIONS.AGENT_AUTOMATION_RUN,
    PERMISSIONS.AGENT_AUTOMATION_DELETE,
  ]);
  await admin.json("/api/users/" + user.id, "PATCH", { roleIds: [roleId] });
  operator = await h.signIn("scheduler", "Password123!");
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => h?.dispose());

async function create(name: string, config: Record<string, unknown> = {}) {
  const res = await admin.json(base, "POST", { ...rule, ...payload(), name, ...config });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}
const path = (id: number) => base + "/" + id;
type Run = {
  runId: string;
  threadId: string;
  automationId: number;
  status: string;
  deliveryResults: { status: string }[];
};
async function history(id: number) {
  const res = await admin.request(runs + "?automationId=" + id);
  return ((await res.json()) as { items: Run[] }).items;
}
async function finished(id: number, channels = 0, previous?: string) {
  let run: Run | undefined;
  await waitForCondition(async () => {
    run = (await history(id)).find(
      (r) =>
        r.runId !== previous && r.status !== "running" && r.deliveryResults.length === channels,
    );
    return !!run;
  }, 15000);
  return run!;
}

it("separates monitor handlers and validates explicit time zones and five Cron fields", async () => {
  expect(await (await admin.request("/api/monitor/jobs/handlers")).text()).not.toContain(
    "agent.run",
  );
  for (const invalid of [
    { timezone: "+08:00" },
    { cronExpression: "0 9 *" },
    { cronExpression: "* * * * * *" },
    { cronExpression: "0 27 * * *" },
    { prompt: " " },
    { timeoutMs: 9999 },
    { overlapPolicy: "allow" },
    { userId: user.id },
    { serviceAccountId: user.id },
    { delivery: { notice: { enabled: true, recipientUserIds: [user.id] } } },
    { delivery: { webhook: { enabled: true } } },
    { handlerKey: "agent.run" },
  ]) {
    expect((await admin.json(base, "POST", { ...rule, ...payload(), ...invalid })).status).toBe(
      400,
    );
  }
  const seconds = await admin.request(base + "/cron-preview?expression=*+*+*+*+*+*&timezone=UTC");
  expect(seconds.status).toBe(400);
  expect(await seconds.json()).toMatchObject({ messageKey: "errors.cronFields" });
  const preview = base + "/cron-preview?expression=0+9+*+*+*&timezone=";
  expect((await admin.request(preview + "Moon")).status).toBe(400);
  const result = (await (await admin.request(preview + "Asia%2FShanghai")).json()) as {
    nextRuns: string[];
  };
  expect(result.nextRuns).toHaveLength(5);
  expect(result.nextRuns.every((date) => date.endsWith("T01:00:00.000Z"))).toBe(true);
});

it("serializes creates at the per-User limit while allowing edits and other owners", async () => {
  await h.pool.query(
    "INSERT INTO agent_automations (name, user_id, agent_slug, cron_expression, timezone, prompt, status) SELECT 'Limit ' || n, $1, 'copilot', '0 9 * * *', 'UTC', 'Briefing', 'paused' FROM generate_series(1, 49) n",
    [user.id],
  );
  try {
    const results = await Promise.all(
      ["A", "B"].map((suffix) =>
        operator.json(base, "POST", {
          ...rule,
          ...payload(),
          name: "Limit " + suffix,
        }),
      ),
    );
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 400]);
    const { id } = (await results.find((r) => r.ok)!.json()) as { id: number };
    expect((await operator.json(path(id), "PATCH", { description: "At capacity" })).status).toBe(
      200,
    );
    const other = await create("Another owner");
    expect((await admin.json(path(other), "DELETE")).status).toBe(200);
  } finally {
    await h.pool.query("DELETE FROM agent_automations WHERE user_id=$1 AND name LIKE 'Limit %'", [
      user.id,
    ]);
  }
});

it("keeps prompts and notification content out of the Audit Log", async () => {
  const id = await create("Audit", {
    delivery: {
      notice: { enabled: true, title: "Confidential subject" },
    },
  });
  const { items } = (await (
    await admin.request("/api/logs/audit?action=agent:automation:create")
  ).json()) as { items: { id: number; statusCode: number }[] };
  const entry = items.find((item) => item.statusCode === 201)!;
  const detail = await (await admin.request("/api/logs/audit/" + entry.id)).json();
  expect(detail).toMatchObject({
    payload: { after: { id, agentSlug: "copilot", channels: ["notice"] } },
  });
  expect(JSON.stringify(detail)).not.toMatch(/private-value|Confidential subject/);
});

async function tick(id: number, expected: "completed" | "failed") {
  const queue = h.jobsModule.queueRegistry.get("agent-automations")!;
  const job = await queue.add(
    "scheduled",
    { automationId: id, triggerType: "scheduled" },
    { removeOnComplete: false },
  );
  await waitForCondition(async () => (await job.getState()) === expected, 10000);
}
it("keeps a failed briefing when chat is paused after scheduling", async () => {
  const id = await create("Paused after scheduling", { status: "enabled" });
  const settings = "/api/agents/settings/agent";
  try {
    expect((await admin.json(settings, "PATCH", { "agent.chatEnabled": false })).status).toBe(200);
    expect((await admin.json(path(id) + "/run", "POST")).status).toBe(409);
    await tick(id, "failed");
    const response = await admin.request(path(id) + "/runs");
    expect(await response.json()).toMatchObject({
      total: 1,
      items: [
        { status: "failed", triggerType: "scheduled", failure: expect.stringContaining("AI") },
      ],
    });
  } finally {
    await admin.json(settings + "/reset", "POST", { keys: ["agent.chatEnabled"] });
    await admin.json(path(id), "DELETE");
  }
});
it("blocks a previously scheduled execution after banning its owner", async () => {
  const created = await operator.json(base, "POST", {
    ...rule,
    ...payload(),
    name: "Revoked",
    status: "enabled",
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: number };
  const status = "/api/users/" + user.id + "/status";
  expect((await admin.json(status, "POST", { banned: true })).status).toBe(200);
  const calls = adapter.state.callCount;
  try {
    await tick(id, "failed");
    expect(await history(id)).toEqual([]);
    expect(adapter.state.callCount).toBe(calls);
    // Execution audits are persisted by a separate Worker.
    await waitForCondition(async () => {
      const audit = await admin.request("/api/logs/audit?action=agent:automation:execute");
      const { items } = (await audit.json()) as { items: { statusCode: number }[] };
      return items.some((item) => item.statusCode === 403);
    });
  } finally {
    await admin.json(status, "POST", { banned: false });
    operator = await h.signIn("scheduler", "Password123!");
    expect(await (await operator.request(path(id))).json()).toMatchObject({
      status: "paused",
      consecutiveFailures: 1,
      pausedReason: expect.any(String),
    });
    await operator.json(path(id), "DELETE");
  }
});

it("isolates every personal route even from Super Admin and blocks Impersonation", async () => {
  expect(await (await operator.request(base + "/options")).json()).toEqual({
    defaultTimezone: expect.any(String),
    defaultTimeoutMs: 300_000,
    defaultApprovalTimeoutMinutes: 1440,
    agents: [{ slug: "copilot", name: expect.any(String) }],
    userEmail: "scheduler@example.test",
    mailConfigured: true,
  });
  const input = { ...rule, ...payload(), name: "Personal" };
  const created = await operator.json(base, "POST", input);
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: number };
  adapter.setResponses([{ text: "Only the owner sees this report" }]);
  expect((await operator.json(path(id) + "/run", "POST")).status).toBe(202);
  await waitForCondition(
    async () =>
      (await (await operator.request(path(id) + "/runs")).text()).includes(
        "Only the owner sees this report",
      ),
    10000,
  );
  const {
    items: [briefing],
  } = (await (await operator.request(path(id) + "/runs")).json()) as { items: [Run] };
  const chat = "/api/agents/copilot/chat?threadId=" + briefing.threadId;
  expect(await (await operator.request(chat)).text()).toContain("Only the owner sees this report");
  expect(await (await admin.request(chat)).text()).not.toContain("Only the owner sees this report");
  for (const route of [runs + "?automationId=" + id, runs + "/" + briefing.runId]) {
    const result = await admin.request(route);
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("Only the owner sees this report");
  }
  const adminId = await create(input.name);
  expect(await (await admin.request(base + "?keyword=Personal")).json()).toMatchObject({
    total: 1,
    items: [{ id: adminId }],
  });
  const imp = await admin.json("/api/users/" + user.id + "/impersonate", "POST");
  expect(imp.status).toBe(200);
  const impersonated = createTestSession(h.app, imp.headers.getSetCookie());
  for (const suffix of ["", "/options", "/cron-preview?expression=0+9+*+*+*&timezone=UTC"]) {
    expect((await impersonated.request(base + suffix)).status).toBe(403);
  }
  expect((await impersonated.json(base, "POST", input)).status).toBe(403);
  for (const [session, status] of [
    [admin, 404],
    [impersonated, 403],
  ] as const) {
    expect((await session.request(path(id))).status).toBe(status);
    expect((await session.request(path(id) + "/runs")).status).toBe(status);
    expect((await session.json(path(id), "PATCH", { name: "Other" })).status).toBe(status);
    expect((await session.json(path(id) + "/status", "PATCH", { status: "enabled" })).status).toBe(
      status,
    );
    expect((await session.json(path(id) + "/run", "POST")).status).toBe(status);
    expect((await session.json(path(id), "DELETE")).status).toBe(status);
  }
  expect((await operator.json(path(id), "DELETE")).status).toBe(200);
});

it("allows a business administrator to manage automations without monitoring access", async () => {
  const manager = await h.createUser({
    username: "automation-manager",
    name: "Manager",
    email: "manager@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const roleId = await role("automation_manager", [
    ...personalPermissions,
    PERMISSIONS.AGENT_AUTOMATION_LIST,
    PERMISSIONS.AGENT_AUTOMATION_CREATE,
    PERMISSIONS.AGENT_AUTOMATION_UPDATE,
    PERMISSIONS.AGENT_AUTOMATION_DELETE,
  ]);
  expect(
    (await admin.json("/api/users/" + manager.id, "PATCH", { roleIds: [roleId] })).status,
  ).toBe(200);
  const session = await h.signIn("automation-manager", "Password123!");
  expect((await session.request("/api/monitor/jobs")).status).toBe(403);
  const input = { ...rule, ...payload(), name: "Department report" };
  const created = await session.json(base, "POST", input);
  expect(created.status).toBe(201);
  const record = (await created.json()) as { id: number };
  expect(record).not.toHaveProperty("departmentId");
  expect((await session.json(base, "POST", input)).status).toBe(409);
  expect((await session.json(path(record.id), "PATCH", { name: "Updated report" })).status).toBe(
    200,
  );
  expect((await session.json(path(record.id) + "/run", "POST")).status).toBe(403);
  expect((await session.json(path(record.id), "DELETE")).status).toBe(200);
});

it("scopes CRUD, preserves untouched configuration and reconciles enabled schedules", async () => {
  const id = await create("Scope");
  expect(
    await (await admin.json(path(id), "PATCH", { description: "Updated" })).json(),
  ).toMatchObject({ description: "Updated", status: "paused", nextRunAt: null });
  const res = await admin.json(path(id) + "/status", "PATCH", { status: "enabled" });
  expect(await res.json()).toMatchObject({ nextRunAt: expect.any(String) });
  const queue = h.jobsModule.queueRegistry.get("agent-automations")!;
  expect(await queue.getJobScheduler(String(id))).toMatchObject({
    pattern: rule.cronExpression,
    tz: rule.timezone,
  });
  await queue.removeJobScheduler(String(id));
  await queue.upsertJobScheduler("orphan", { pattern: "0 0 1 1 *" });
  await h.agentAutomations!.reconcile();
  expect(await queue.getJobScheduler(String(id))).toBeDefined();
  expect(await queue.getJobScheduler("orphan")).toBeUndefined();
  expect(
    await (await admin.request(base + "?status=enabled&keyword=Scope&agentSlug=copilot")).json(),
  ).toMatchObject({ total: 1 });
  const resRole = await admin.json("/api/roles", "POST", {
    name: "Creator only",
    code: "creator_only",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [
      PERMISSIONS.AGENT_AUTOMATION_LIST,
      PERMISSIONS.AGENT_AUTOMATION_UPDATE,
      PERMISSIONS.AGENT_AUTOMATION_DELETE,
      PERMISSIONS.AGENT_AUTOMATION_RUN,
    ],
  });
  const limitedUser = await h.createUser({
    username: "limited-auto",
    name: "Limited",
    email: "limited-auto@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  await admin.json("/api/users/" + limitedUser.id, "PATCH", {
    roleIds: [((await resRole.json()) as { id: number }).id],
  });
  const limited = await h.signIn("limited-auto", "Password123!");
  expect(await (await limited.request(base)).json()).toMatchObject({ total: 0 });
  expect((await limited.request(path(id))).status).toBe(404);
  expect((await limited.json(path(id), "PATCH", { name: "new" })).status).toBe(404);
  expect((await limited.json(path(id) + "/status", "PATCH", { status: "paused" })).status).toBe(
    404,
  );
  expect((await limited.json(path(id) + "/run", "POST")).status).toBe(404);
  expect((await limited.json(path(id), "DELETE")).status).toBe(404);
  expect((await admin.json(path(id), "DELETE")).status).toBe(200);
  expect(await queue.getJobScheduler(String(id))).toBeUndefined();
  expect((await admin.request(path(id))).status).toBe(404);
});

it("protects referenced Agent Definitions and checks the owner role policy", async () => {
  const definitions = "/api/agents/definitions";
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
  const slug = "automation-only";
  const roleId = await role("other_role", [PERMISSIONS.AGENT_CHAT]);
  expect(
    (await admin.json(definitions, "POST", { ...fields, slug, allowedRoleIds: [roleId] })).status,
  ).toBe(201);
  expect(
    (await operator.json(base, "POST", { ...rule, ...payload(), agentSlug: slug })).status,
  ).toBe(403);
  expect((await admin.json(definitions + "/" + slug, "PUT", fields)).status).toBe(200);
  const id = await create("Test binding", { agentSlug: slug });
  expect((await admin.json(definitions + "/" + slug, "DELETE")).status).toBe(409);
  await admin.json(path(id), "DELETE");
  expect((await admin.json(definitions + "/" + slug, "DELETE")).status).toBe(200);
});

it("charges the owner and enforces its AI request quota before inference", async () => {
  const quota = await admin.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: h.seeded!.superAdminUserId,
    metricCode: "ai.requests",
    period: "month",
    limit: 1,
  });
  expect(quota.status).toBe(201);
  const { id } = (await quota.json()) as { id: number };
  try {
    adapter.setResponses([{ text: "Within budget" }]);
    const first = await create("Metered", { status: "enabled" });
    const second = await create("Exhausted", { status: "enabled" });
    await tick(first, "completed");
    expect((await history(first))[0]?.status).toBe("completed");
    const calls = adapter.state.callCount;
    await tick(second, "failed");
    expect(adapter.state.callCount).toBe(calls);
    await admin.json(path(first), "DELETE");
    await admin.json(path(second), "DELETE");
  } finally {
    await admin.json("/api/metering/quotas/" + id, "DELETE");
  }
});

it("starts independent threads with local and ISO context, skips all delivery on a test run and records subsequent delivery", async () => {
  const digest = () => emails.filter((message) => message.subject === "Daily digest");
  const prompts: string[] = [];
  const answer = ({ request }: { request: { systemPrompts?: unknown } }) => {
    prompts.push(JSON.stringify(request.systemPrompts));
    return { text: "Daily report ready" };
  };
  adapter.setResponses([answer, answer]);
  const delivery = {
    notice: {
      enabled: true,
      title: "Private report",
    },
    email: { enabled: true, subject: "Daily digest" },
  };
  const id = await create("Daily", { delivery });
  const runPath = path(id) + "/run";
  expect((await admin.json(runPath, "POST", { skipDelivery: true })).status).toBe(202);
  const first = await finished(id, 2);
  expect(first).toMatchObject({
    automationId: id,
    automationName: "Daily",
    triggerType: "manual",
    status: "completed",
    skipDelivery: true,
  });
  expect(first.deliveryResults.every((x) => x.status === "skipped")).toBe(true);
  expect(await (await admin.request("/api/notifications?group=agent")).text()).not.toContain(
    "Private report",
  );
  expect(digest()).toHaveLength(0);
  expect(prompts[0]).toContain(rule.timezone);
  expect(prompts[0]).toContain("localTime");
  expect(prompts[0]).toContain("triggeredAt");
  const detail = (await (await admin.request(path(id))).json()) as { lastSucceededAt: string };
  expect(detail).toMatchObject({
    lastRun: { runId: first.runId, status: "completed" },
    lastTriggeredAt: expect.any(String),
  });
  acceptMail = true;
  try {
    expect((await admin.json(runPath, "POST")).status).toBe(202);
    const second = await finished(id, 2, first.runId);
    expect(second.threadId).not.toBe(first.threadId);
    expect(prompts[1]).toContain(detail.lastSucceededAt);
    expect(await (await admin.request(runs + "/" + second.runId)).json()).toMatchObject({
      automationId: id,
      skipDelivery: false,
      status: "completed",
      deliveryResults: expect.arrayContaining([
        { channel: "notice", status: "sent" },
        { channel: "email", status: "sent" },
      ]),
    });
    const options = (await (await admin.request(base + "/options")).json()) as {
      userEmail: string;
    };
    expect(digest()).toMatchObject([
      {
        to: [options.userEmail],
        subject: "Daily digest",
        text: expect.stringContaining("Daily report ready"),
        html: expect.stringContaining("/agent/automations?automationId=" + id),
        sensitiveContent: true,
      },
    ]);
    const feed = await (await admin.request(path(id) + "/runs?pageSize=1")).json();
    expect(feed).toMatchObject({
      total: 2,
      items: [
        {
          runId: second.runId,
          agentId: "copilot",
          threadId: second.threadId,
          summary: "Daily report ready",
          triggerType: "manual",
          skipDelivery: false,
          toolNames: [],
          totalTokens: expect.any(Number),
          durationMs: expect.any(Number),
        },
      ],
    });
    for (const url of [runs + "?automationId=" + id, runs + "/" + second.runId]) {
      const res = await admin.request(url);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toMatch(/Daily report ready|"summary"/);
    }
    const inbox = "/api/notifications?group=agent&keyword=Private%20report";
    expect(await (await admin.request(inbox)).json()).toMatchObject({
      total: 1,
      items: [
        {
          title: "Private report",
          topicKey: "agent.automation",
          eventType: "agent.automation.completed",
          actionUrl: "/agent/automations?automationId=" + id + "&runId=" + second.runId,
        },
      ],
    });
    expect(await (await admin.request("/api/notices/inbox")).text()).not.toContain(
      "Private report",
    );
    expect(await (await operator.request(inbox)).text()).not.toContain("Private report");
    expect((await admin.request(runs + "/" + second.runId + "?automationId=999999")).status).toBe(
      404,
    );
  } finally {
    acceptMail = true;
  }
});

it("reports the failed run without counting it against a renamed automation", async () => {
  const gate = Promise.withResolvers<void>();
  adapter.setResponses([
    async () => {
      await gate.promise;
      throw new Error("Unavailable");
    },
  ]);
  const id = await create("Before rename", { status: "enabled" });
  const running = tick(id, "failed");
  try {
    await waitForCondition(async () => (await history(id))[0]?.status === "running");
    expect((await admin.json(path(id), "PATCH", { name: "After rename" })).status).toBe(200);
  } finally {
    gate.resolve();
  }
  await running;
  expect(await (await admin.request(path(id))).json()).toMatchObject({
    name: "After rename",
    status: "enabled",
    consecutiveFailures: 0,
  });
  expect(
    await (await admin.request("/api/notifications?group=agent&keyword=Before%20rename")).json(),
  ).toMatchObject({
    items: [{ eventType: "agent.automation.failed" }],
  });
  await admin.json(path(id), "DELETE");
});

it("rejects concurrent manual requests while the first is running", async () => {
  const gate = Promise.withResolvers<void>();
  adapter.setResponses([
    async () => {
      await gate.promise;
      return { text: "done" };
    },
  ]);
  const id = await create("Overlap", { status: "enabled" });
  try {
    expect((await admin.json(path(id) + "/run", "POST")).status).toBe(202);
    await waitForCondition(async () => (await history(id))[0]?.status === "running");
    expect((await admin.json(path(id) + "/run", "POST")).status).toBe(409);
    await tick(id, "completed");
    expect(await history(id)).toHaveLength(1);
  } finally {
    gate.resolve();
  }
  await finished(id);
  await admin.json(path(id), "DELETE");
});
it("schedules a private briefing and records unavailable mail independently", async () => {
  adapter.setResponses([{ text: "Scheduled result" }]);
  const id = await create("Cron", {
    status: "enabled",
    delivery: { email: { enabled: true } },
  });
  try {
    acceptMail = false;
    await tick(id, "completed");
    expect(await finished(id, 1)).toMatchObject({
      triggerType: "scheduled",
      status: "completed",
      deliveryResults: [{ channel: "email", status: "failed", error: expect.any(String) }],
    });
  } finally {
    acceptMail = true;
    await admin.json(path(id), "DELETE");
  }
});

it("limits Super Admin and delegated agents to read-only tools and records calls without approvals", async () => {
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

  const tools = [
    "countMyConversations",
    "updateUserStatus",
    "exportBannedUsers",
    "createNoticeDraft",
    "openUsers",
  ];
  for (const slug of ["reader", "planner"]) {
    const response = await admin.json("/api/agents/definitions", "POST", {
      ...fields,
      name: slug,
      slug,
      tools,
      delegateAgentSlugs: slug === "planner" ? ["reader"] : [],
    });
    expect(response.status).toBe(201);
  }
  const exposed: string[][] = [];
  adapter.setResponses([
    ({ request }) => {
      exposed.push(request.tools?.map((t) => t.name) ?? []);
      expect(JSON.stringify(request.systemPrompts)).toContain("read-only personal automation");
      return { toolCalls: [{ name: "delegate_reader", input: { task: "Count conversations" } }] };
    },
    ({ request }) => {
      exposed.push(request.tools?.map((t) => t.name) ?? []);
      return { toolCalls: [{ name: "countMyConversations", input: {} }] };
    },
    { text: "Read only" },
    { text: "Finished" },
  ]);
  const id = await create("Read only", {
    agentSlug: "planner",
    status: "enabled",
    accessLevel: "read_only",
  });
  await tick(id, "completed");
  const run = await finished(id);
  expect(run.status).toBe("completed");
  expect(exposed).toEqual([["countMyConversations", "delegate_reader"], ["countMyConversations"]]);
  const detail = await (await admin.request(runs + "/" + run.runId)).json();
  expect(detail).toMatchObject({ pendingInterruptCount: 0, interrupts: [] });
  expect(await (await admin.request(path(id) + "/runs")).json()).toMatchObject({
    items: [
      {
        summary: "Finished",
        toolNames: expect.arrayContaining(["countMyConversations", "delegate_reader"]),
      },
    ],
  });
});

it("finishes a User lookup without opening the interactive status form", async () => {
  adapter.setResponses([
    { toolCalls: [{ name: "requestUserStatus", input: { name: "scheduler" } }] },
    { text: "Status checked" },
  ]);
  const id = await create("Status check", { status: "enabled" });
  try {
    await tick(id, "completed");
    const run = await finished(id);
    expect(await (await admin.request(path(id) + "/runs")).json()).toMatchObject({
      items: [
        {
          status: "completed",
          summary: "Status checked",
          toolNames: ["requestUserStatus"],
        },
      ],
    });
    expect(await (await admin.request(runs + "/" + run.runId)).json()).toMatchObject({
      pendingInterruptCount: 0,
      interrupts: [],
    });
  } finally {
    await admin.json(path(id), "DELETE");
  }
});

const pendingPath = "/api/agent/approvals/pending-mine";
const draftCall = {
  name: "createNoticeDraft",
  input: { title: "Automatic draft", noticeType: "notice", content: "Briefing" },
};
async function approve(runId: string) {
  const { items } = (await (await admin.request(pendingPath)).json()) as {
    items: { runId: string; interruptId: string; expiresAt: string; requestedAt: string }[];
  };
  const item = items.find((row) => row.runId === runId)!;
  expect(item).toBeDefined();
  const decide = "/api/agents/approvals/" + item.interruptId + "/decide";
  expect((await operator.json(decide, "POST", { decision: "approve" })).status).toBe(404);
  expect((await admin.json(decide, "POST", { decision: "approve" })).status).toBe(202);
  expect(await (await admin.request(pendingPath)).text()).not.toContain(item.interruptId);
  return item;
}
it("runs once, keeps the automation thread out of chat and carries a literal previous briefing", async () => {
  const id = await create("Once $& {{now}}", {
    triggerType: "once",
    runAt: new Date(Date.now() + 2500).toISOString(),
    status: "enabled",
    carryLastResult: true,
    prompt: "{{automation_name}} at {{now}} since {{last_run_at}} and {{last_success_at}}",
  });
  const requests: string[] = [];
  adapter.setResponses([
    ({ request }) => {
      requests.push(JSON.stringify(request));
      return { text: "First result" };
    },
    ({ request }) => {
      requests.push(JSON.stringify(request));
      return { text: "Follow-up result" };
    },
  ]);
  const first = await finished(id);
  await waitForCondition(
    async () =>
      !!((await (await admin.request(path(id))).json()) as { lastSucceededAt: string })
        .lastSucceededAt,
  );
  expect(await (await admin.request(path(id))).json()).toMatchObject({
    status: "paused",
    nextRunAt: null,
    cronExpression: "",
  });
  const url = "/api/agents/copilot/threads";
  expect(await (await admin.request(url)).text()).not.toContain(first.threadId);
  expect((await admin.request(url + "/" + first.threadId)).status).toBe(200);
  expect((await operator.request(url + "/" + first.threadId)).status).toBe(404);
  expect(requests[0]).toContain("Once $& {{now}} at ");
  expect(requests[0]).not.toContain("{{last_run_at}}");
  expect((await admin.json(path(id) + "/run", "POST")).status).toBe(202);
  await finished(id, 0, first.runId);
  expect(requests[1]).toContain("First result");
  adapter.setResponses([{ text: "Follow-up in the same thread" }]);
  const reply = await admin.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn(first.threadId, "follow-up"),
  );
  expect(await reply.text()).toContain("Follow-up in the same thread");
  expect(await (await admin.request(url)).text()).not.toContain(first.threadId);
});
it("resumes confirmed writes with delivery and limits grants to the owner's approved tools", async () => {
  const id = await create("Confirm", {
    status: "enabled",
    approvalTimeoutMinutes: 15,
    delivery: { notice: { enabled: true } },
  });
  const grants = path(id) + "/grants";
  expect((await admin.json(grants, "POST", { toolName: "createMyAutomation" })).status).toBe(400);
  adapter.setResponses([{ toolCalls: [draftCall] }]);
  await tick(id, "completed");
  const interrupted = await finished(id);
  expect(interrupted.status).toBe("interrupted");
  expect((await admin.json(path(id) + "/run", "POST")).status).toBe(409);
  await waitForCondition(() =>
    emails.some((message) =>
      message.text.includes(
        "/agent/automations?automationId=" + id + "&runId=" + interrupted.runId,
      ),
    ),
  );
  expect(await (await admin.request("/api/notifications?group=approval")).json()).toMatchObject({
    total: 0,
  });
  const item = await approve(interrupted.runId);
  expect(Date.parse(item.expiresAt) - Date.parse(item.requestedAt)).toBe(900000);
  const resumed = await finished(id, 1, interrupted.runId);
  expect(resumed).toMatchObject({ status: "completed", deliveryResults: [{ status: "sent" }] });
  const { agentRuns, agentDefinitions, agentDefinitionVersions } = schema;
  const [published] = await h.db
    .select({
      definitionId: agentDefinitions.id,
      definitionVersionId: agentDefinitionVersions.id,
      definitionVersionNumber: agentDefinitionVersions.versionNumber,
    })
    .from(agentDefinitions)
    .innerJoin(
      agentDefinitionVersions,
      eq(agentDefinitions.publishedVersionId, agentDefinitionVersions.id),
    )
    .where(eq(agentDefinitions.slug, "copilot"));
  const turns = await h.db
    .select()
    .from(agentRuns)
    .where(inArray(agentRuns.runId, [interrupted.runId, resumed.runId]));
  expect(turns).toHaveLength(2);
  for (const turn of turns)
    expect(turn).toMatchObject({
      ...published,
      agentSlug: "copilot",
      originThreadId: turn.threadId,
      authzSnapshot: { authChannel: "automation", automationId: id, userId: turn.userId },
    });
  expect((await history(id)).find((row) => row.runId === interrupted.runId)).toMatchObject({
    status: "completed",
    finishedAt: expect.any(String),
    durationMs: expect.any(Number),
    deliveryResults: [],
  });
  expect(await (await admin.request("/api/notifications?group=agent")).text()).toContain(
    "automationId=" + id + "&runId=" + resumed.runId,
  );
  expect((await operator.request(grants)).status).toBe(404);
  expect(await (await admin.request(grants)).json()).toMatchObject({
    grants: [],
    candidates: [{ toolName: draftCall.name, riskLevel: "write" }],
  });
  const grant = await admin.json(grants, "POST", { toolName: draftCall.name });
  expect(grant.status).toBe(201);
  adapter.setResponses([{ toolCalls: [draftCall] }]);
  await tick(id, "completed");
  expect((await history(id))[0]).toMatchObject({
    status: "completed",
    deliveryResults: [{ status: "sent" }],
  });
  const remove = grants + "/" + ((await grant.json()) as { id: number }).id;
  expect((await operator.json(remove, "DELETE")).status).toBe(404);
  expect((await admin.json(remove, "DELETE")).status).toBe(200);
  adapter.setResponses([{ toolCalls: [draftCall] }]);
  await tick(id, "completed");
  expect((await history(id))[0]?.status).toBe("interrupted");
  await admin.json(path(id), "DELETE");
});
it.each(["initial", "resumed"] as const)(
  "audits a failed briefing commit on the %s turn without repeating a write",
  async (phase) => {
    const id = await create("Briefing " + phase, { status: "enabled" });
    // Reject just this briefing in the isolated database, after the Agent Run has completed.
    await h.pool.query(`ALTER TABLE agent_runs ADD CONSTRAINT reject_briefing
      CHECK (automation_id <> ${id} OR NOT (details ? 'summary'))`);
    try {
      const title = "One approved action";
      if (phase === "resumed") {
        adapter.setResponses([
          { toolCalls: [{ ...draftCall, input: { ...draftCall.input, title } }] },
        ]);
        await tick(id, "completed");
        await approve((await finished(id)).runId);
      } else {
        adapter.setResponses([{ text: "Ready" }]);
        await tick(id, "failed");
      }
      await waitForCondition(async () => {
        const data = (await (await admin.request(path(id))).json()) as {
          consecutiveFailures: number;
        };
        return data.consecutiveFailures === 1;
      });
      const run = await finished(id);
      expect(run.status).toBe("completed");
      const { rows } = await h.pool.query(
        "select details ? 'summary' as saved from agent_runs where run_id=$1",
        [run.runId],
      );
      expect(rows).toEqual([{ saved: false }]);
      const notices = await admin.request("/api/notices?keyword=One%20approved%20action");
      expect(await notices.json()).toMatchObject({ total: phase === "resumed" ? 1 : 0 });
      await waitForCondition(async () => {
        const { rows: audits } = await h.pool.query(
          "select status_code from sys_audit_logs where action='agent:automation:execute' and payload->'meta'->>'runId'=$1",
          [run.runId],
        );
        return audits.length === 1 && audits[0].status_code === 500;
      });
    } finally {
      await h.pool.query("ALTER TABLE agent_runs DROP CONSTRAINT reject_briefing");
      await admin.json(path(id), "DELETE");
    }
  },
);

it("auto-writes without exposing automation mutations to the model", async () => {
  const id = await create("Auto", {
    status: "enabled",
    accessLevel: "auto_write",
    cronExpression: "0 9 * * 1,3,5",
  });
  const exposed: string[] = [];
  adapter.setResponses([
    ({ request }) => {
      exposed.push(...(request.tools ?? []).map((t) => t.name));
      return { toolCalls: [draftCall] };
    },
  ]);
  await tick(id, "completed");
  expect(exposed).toContain(draftCall.name);
  expect(exposed).not.toContain("createMyAutomation");
  expect(exposed).not.toContain("updateMyAutomationStatus");
  expect((await history(id))[0]?.status).toBe("completed");
  expect(await (await admin.request(path(id) + "/runs")).json()).toMatchObject({
    items: [{ toolNames: [draftCall.name] }],
  });
  await admin.json(path(id), "DELETE");
});
const preferencePath = "/api/me/notification-preferences";
it("intersects rule delivery with global channel preferences without topic opt-out blocking briefings", async () => {
  expect(await (await admin.request("/api/webhooks/events")).text()).not.toContain(
    "agent.automation.",
  );
  const id = await create("Email only", {
    status: "enabled",
    delivery: { notice: { enabled: false }, email: { enabled: true, subject: "Owner digest" } },
  });
  try {
    adapter.setResponses([{ text: "Global opt-out" }, { text: "Topic opt-out ignored" }]);
    expect(
      (
        await admin.json(preferencePath, "PATCH", {
          channelOverrides: { email: false, in_app: true },
          topicOverrides: { "agent.automation": { in_app: true, email: true } },
        })
      ).status,
    ).toBe(200);
    await tick(id, "completed");
    expect((await history(id))[0]).toMatchObject({
      status: "completed",
      deliveryResults: [{ channel: "email", status: "skipped" }],
    });
    expect(emails.some((message) => message.subject === "Owner digest")).toBe(false);

    expect(
      (
        await admin.json(preferencePath, "PATCH", {
          channelOverrides: { email: true, in_app: true },
          topicOverrides: { "agent.automation": { in_app: true, email: false } },
        })
      ).status,
    ).toBe(200);
    await tick(id, "completed");
    await waitForCondition(() => emails.some((message) => message.subject === "Owner digest"));
    await waitForCondition(async () => {
      const [latest] = await history(id);
      return Boolean(latest?.deliveryResults?.some((entry) => entry.status === "sent"));
    });
    expect((await history(id))[0]).toMatchObject({
      status: "completed",
      deliveryResults: [{ channel: "email", status: "sent" }],
    });
    expect(
      await (await admin.request("/api/notifications?group=agent&keyword=Email%20only")).json(),
    ).toMatchObject({ total: 0 });
  } finally {
    await admin.json(preferencePath, "PATCH", {
      channelOverrides: { email: true },
      topicOverrides: { "agent.automation": { email: true } },
    });
    await admin.json(path(id), "DELETE");
  }
});
it.each([
  { status: "delivered", receipt: "sent", attempts: 1 },
  { status: "cancelled", receipt: "skipped", attempts: 0 },
])("keeps the briefing silent in quiet hours ($status)", async ({ status, receipt, attempts }) => {
  const users = schema.sysUsers;
  const owner = eq(users.id, h.seeded!.superAdminUserId);
  const [before] = await h.db.select({ email: users.email }).from(users).where(owner);
  const subject = "Midnight digest " + status;
  const id = await create("Midnight", {
    status: "enabled",
    delivery: {
      notice: { enabled: true, title: "Quiet report" },
      email: { enabled: true, subject },
    },
  });
  const queue = h.notifications.queue.getQueue();
  const stream = await admin.openSseStream();
  await stream.nextRealtimeEvent("connected");
  await queue.pause();
  try {
    expect(
      (
        await admin.json(preferencePath, "PATCH", {
          quietHoursEnabled: true,
          quietHoursStart: "22:00",
          quietHoursEnd: "00:00",
        })
      ).status,
    ).toBe(200);
    adapter.setResponses([{ text: "Nightly report ready" }]);
    await tick(id, "completed");
    const { payload } = await stream.nextRealtimeEvent("notification.created");
    expect(payload).toMatchObject({
      topicKey: "agent.automation",
      title: "Quiet report",
      silent: true,
    });
    const d = schema.sysNotificationDeliveries;
    const read = () =>
      h.db.select().from(d).where(eq(d.notificationId, payload.notificationId)).orderBy(d.channel);
    const deliveries = await read();
    expect(deliveries).toMatchObject([
      {
        channel: "email",
        status: "deferred",
        payloadEncrypted: expect.any(String),
        nextAttemptAt: expect.any(Date),
      },
      { channel: "in_app", status: "delivered", payloadEncrypted: null },
    ]);
    const job = await queue.getJob(deliveries[0]!.id);
    expect(job?.data).toEqual({ deliveryId: deliveries[0]!.id });
    expect((await history(id))[0]?.deliveryResults).toEqual([
      { channel: "notice", status: "sent" },
    ]);
    const digest = () => emails.filter((message) => message.subject === subject);
    expect(digest()).toHaveLength(0);
    if (status === "cancelled") {
      await h.db.update(users).set({ email: "changed@example.test" }).where(owner);
    }
    await queue.resume();
    await expect
      .poll(async () => (await read())[0], { timeout: 8000 })
      .toMatchObject({
        status,
        payloadEncrypted: null,
        attempts,
      });
    await expect.poll(() => queue.getJobState(deliveries[0]!.id)).toBe("completed");
    expect((await queue.getJob(deliveries[0]!.id))?.attemptsMade).toBe(1);
    expect(digest()).toHaveLength(attempts);
    expect((await history(id))[0]?.deliveryResults).toEqual([
      { channel: "notice", status: "sent" },
      { channel: "email", status: receipt },
    ]);
  } finally {
    if (status === "cancelled") {
      await h.db.update(users).set({ email: before!.email }).where(owner);
    }
    await queue.resume();
    await stream.close();
    await admin.json(preferencePath, "PATCH", {
      quietHoursEnabled: false,
      quietHoursEnd: "08:00",
    });
    await admin.json(path(id), "DELETE");
  }
});
it("updates only the failed channel on replay without rerunning the automation", async () => {
  const subject = "Retry digest";
  const id = await create("Retry", {
    status: "enabled",
    delivery: { notice: { enabled: true }, email: { enabled: true, subject } },
  });
  try {
    rejectedSubject = subject;
    adapter.setResponses([{ text: "A confidential report" }]);
    await tick(id, "completed");
    const d = schema.sysNotificationDeliveries;
    const read = () => h.db.select().from(d).where(eq(d.status, "dead_letter"));
    await expect.poll(read, { timeout: 15000, interval: 250 }).toMatchObject([
      {
        topicKey: "agent.automation",
        channel: "email",
        attempts: 3,
        payloadEncrypted: expect.any(String),
      },
    ]);
    const run = (await history(id))[0]!;
    expect(run.deliveryResults).toMatchObject([
      { channel: "notice", status: "sent" },
      { channel: "email", status: "failed", error: expect.any(String) },
    ]);
    const [failed] = await read();
    expect(JSON.stringify(failed)).not.toContain("A confidential report");
    rejectedSubject = undefined;
    const replay = await admin.json(
      "/api/monitor/notifications/deliveries/" + failed!.id + "/replay",
      "POST",
    );
    expect(replay.status).toBe(200);
    const child = (await replay.json()) as { id: string };
    await expect
      .poll(() => history(id))
      .toMatchObject([
        {
          runId: run.runId,
          deliveryResults: [
            { channel: "notice", status: "sent" },
            { channel: "email", status: "sent" },
          ],
        },
      ]);
    const receipts = await h.db
      .select()
      .from(d)
      .where(inArray(d.id, [failed!.id, child.id]));
    expect(receipts.map((row) => row.payloadEncrypted)).toEqual([null, null]);
    expect(emails.filter((message) => message.subject === subject)).toHaveLength(1);
  } finally {
    rejectedSubject = undefined;
    await admin.json(path(id), "DELETE");
  }
});
it("pauses after five failures and clears the reason when explicitly re-enabled", async () => {
  await admin.json("/api/me/preferences", "PATCH", { locale: "en-US" });
  expect(
    (
      await admin.json(preferencePath, "PATCH", {
        channelOverrides: { in_app: false, email: false },
        topicOverrides: { "agent.automation": { in_app: false, email: false } },
        quietHoursEnabled: true,
      })
    ).status,
  ).toBe(200);
  const id = await create("Failures", { status: "enabled" });
  adapter.setResponses(
    Array.from({ length: 5 }, () => () => {
      throw new Error("Unavailable");
    }),
  );
  for (let i = 0; i < 5; i++) await tick(id, "failed");
  expect(await (await admin.request(path(id))).json()).toMatchObject({
    status: "paused",
    consecutiveFailures: 5,
    pausedReason: expect.any(String),
  });
  const alerts = (await (
    await admin.request("/api/notifications?group=agent&keyword=Failures")
  ).json()) as {
    items: { id: string; eventType: string; severity: string }[];
  };
  expect(
    alerts.items.filter(
      (item) => item.eventType === "agent.automation.failed" && item.severity === "error",
    ),
  ).toHaveLength(5);
  const paused = alerts.items.filter((item) => item.eventType === "agent.automation.paused");
  expect(paused).toMatchObject([
    { actionUrl: "/agent/automations?automationId=" + id, severity: "warning" },
  ]);
  expect(await (await admin.request("/api/notifications/" + paused[0]!.id)).json()).toMatchObject({
    body: expect.stringContaining("Automation paused"),
  });
  const delivery = schema.sysNotificationDeliveries;
  const byChannel = await h.db
    .select({ channel: delivery.channel, status: delivery.status })
    .from(delivery)
    .where(inArray(delivery.eventType, ["agent.automation.failed", "agent.automation.paused"]));
  expect(
    byChannel.filter(
      ({ channel, status }) => channel === "email" && status === "skipped_preference",
    ),
  ).toHaveLength(6);
  expect(emails.filter((message) => message.subject.includes("Failures"))).toHaveLength(0);
  await admin.json(preferencePath, "PATCH", {
    channelOverrides: { in_app: true, email: true },
    topicOverrides: { "agent.automation": { in_app: true, email: true } },
    quietHoursEnabled: false,
  });
  await admin.json("/api/me/preferences", "PATCH", { locale: "zh-CN" });
  expect(
    await (await admin.json(path(id) + "/status", "PATCH", { status: "enabled" })).json(),
  ).toMatchObject({ consecutiveFailures: 0, pausedReason: null });
  await admin.json(path(id), "DELETE");
});
it("creates and pauses an automation from approved Copilot proposals", async () => {
  const name = "Copilot weekly";
  const chat = "/api/agents/copilot/chat";
  const propose = async (runId: string, tool: string, input: Record<string, unknown>) => {
    adapter.setResponses([{ toolCalls: [{ name: tool, input }] }]);
    const res = await admin.json(chat, "POST", {
      ...agentTurn("thread-" + runId, runId),
      forwardedProps: { skillName: "schedule" },
    });
    expect(res.status).toBe(200);
    await res.text();
    await approve(runId);
  };
  await propose("proposal-create", "createMyAutomation", {
    name,
    triggerType: "cron",
    cronExpression: "0 9 * * 1,3",
    timezone: "UTC",
    prompt: "Summarize",
    accessLevel: "read_only",
  });
  const find = async () =>
    (
      (await (await admin.request(base + "?keyword=Copilot")).json()) as {
        items: { id: number; status: string }[];
      }
    ).items.find(Boolean);
  await waitForCondition(async () => (await find())?.status === "enabled");
  const id = (await find())!.id;
  adapter.setResponses([
    { toolCalls: [{ name: "listMyAutomations", input: { keyword: name } }] },
    { text: "Listed" },
  ]);
  const listed = await admin.json(chat, "POST", agentTurn("thread-list", "list-mine"));
  expect(await listed.text()).toContain(name);
  await propose("proposal-pause", "updateMyAutomationStatus", {
    automationId: id,
    automationName: name,
    status: "paused",
  });
  await waitForCondition(async () => (await find())?.status === "paused");
});

it("blocks an otherwise authorized API Key on personal routes and listMyAutomations", async () => {
  const name = "Private schedule";
  const id = await create(name);
  const issued = await admin.json("/api/me/api-keys", "POST", {
    name: "Automation key",
    permissions: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.AGENT_AUTOMATION_LIST,
      PERMISSIONS.AGENT_AUTOMATION_CREATE,
      PERMISSIONS.AGENT_AUTOMATION_UPDATE,
      PERMISSIONS.AGENT_AUTOMATION_RUN,
      PERMISSIONS.AGENT_AUTOMATION_DELETE,
    ],
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  expect(issued.status).toBe(201);
  const { token } = (await issued.json()) as { token: string };
  const headers = { Authorization: "Bearer " + token };
  const caller = createTestSession(h.app);
  const url = path(id);
  for (const response of [
    await caller.request(base, { headers }),
    await caller.json(base, "POST", { ...rule, ...payload() }, headers),
    await caller.json(url, "PATCH", { name: "Changed" }, headers),
    await caller.json(url + "/status", "PATCH", { status: "enabled" }, headers),
    await caller.json(url + "/grants", "POST", { toolName: draftCall.name }, headers),
    await caller.json(url + "/run", "POST", undefined, headers),
    await caller.json(url, "DELETE", undefined, headers),
  ])
    expect(response.status).toBe(401);

  adapter.setResponses([
    { toolCalls: [{ name: "listMyAutomations", input: {} }] },
    { text: "Done" },
  ]);
  const reply = await caller.json(
    "/api/agents/copilot/chat",
    "POST",
    agentTurn("key-list", "key-run"),
    headers,
  );
  expect(reply.status).toBe(200);
  const stream = await reply.text();
  expect(stream).toContain("listMyAutomations");
  expect(stream).not.toContain(name);
  expect((await admin.json(url, "DELETE")).status).toBe(200);
});

it("rechecks run Permission at approval, dispatch and the next scheduled execution", async () => {
  const permissions = [
    ...personalPermissions,
    PERMISSIONS.AGENT_AUTOMATION_LIST,
    PERMISSIONS.AGENT_AUTOMATION_CREATE,
    PERMISSIONS.AGENT_AUTOMATION_DELETE,
  ];
  const roleId = await role("automation_runner", [
    ...permissions,
    PERMISSIONS.AGENT_AUTOMATION_RUN,
  ]);
  const created = await admin.json("/api/users", "POST", {
    name: "Runner",
    username: "runner",
    email: "runner@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [roleId],
  });
  expect(created.status).toBe(201);
  const owner = await h.signIn("runner", "Password123!");
  async function schedule(name: string, accessLevel: "auto_write" | "confirm") {
    const res = await owner.json(base, "POST", {
      ...rule,
      ...payload(),
      name,
      status: "enabled",
      accessLevel,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  }
  const pending = await schedule("Pending", "confirm");
  const running = await schedule("Running", "auto_write");
  const queued = await schedule("Queued", "auto_write");
  adapter.setResponses([{ toolCalls: [draftCall] }]);
  await tick(pending, "completed");
  const { items } = (await (await owner.request(pendingPath)).json()) as {
    items: { interruptId: string }[];
  };
  expect(items).toHaveLength(1);
  let revoked = false;
  adapter.setResponses([
    async () => {
      revoked = (
        await admin.json("/api/roles/" + roleId, "PATCH", { permissionCodes: permissions })
      ).ok;
      return { toolCalls: [draftCall] };
    },
    { text: "Done" },
  ]);
  await tick(running, "failed");
  expect(revoked).toBe(true);
  const decision = "/api/agents/approvals/" + items[0]!.interruptId + "/decide";
  expect((await owner.json(decision, "POST", { decision: "approve" })).status).toBe(403);
  const calls = adapter.state.callCount;
  await tick(queued, "failed");
  expect(adapter.state.callCount).toBe(calls);
  for (const id of [running, queued]) {
    expect(await (await owner.request(path(id))).json()).toMatchObject({
      status: "paused",
      consecutiveFailures: 1,
      pausedReason: expect.any(String),
    });
  }
  for (const id of [pending, running, queued]) await owner.json(path(id), "DELETE");
});
