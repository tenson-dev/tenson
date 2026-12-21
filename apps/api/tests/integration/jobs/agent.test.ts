import { createServer } from "node:http";
import { text } from "node:stream/consumers";

import { fakeText } from "@tenson/agent/testing";
import { WEBHOOK_HEADERS, DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import type { MailNotificationAdapter } from "../../../src/lib/mail";
import { verifyWebhookSignature } from "../../../src/modules/webhooks/signing";
import {
  waitForCondition,
  createTestSession,
  createApiTestHarness,
  type ApiTestHarness,
  type TestSession,
} from "../../support/harness";

const adapter = fakeText();
let mailSignal: AbortSignal | undefined;
const mail: MailNotificationAdapter = {
  provider: "smtp",
  get degraded() {
    return !acceptMail;
  },
  async sendMail(_message, signal) {
    if (!signal) return { delivered: true, degraded: false, provider: "smtp" };
    mailSignal = signal;
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    return { delivered: false, degraded: false, provider: "smtp" };
  },
};
let acceptMail = false;
const jobs = "/api/monitor/jobs";
const job = {
  name: "Daily report",
  handlerKey: "agent.run",
  cronExpression: "0 0 1 1 *",
  status: "paused",
};
let h: ApiTestHarness;
let admin: TestSession;

let serviceAccountId: string;
let user: { id: string };
let operator: TestSession;
const payload = () => ({
  agentSlug: "copilot",
  serviceAccountId,
  prompt: "Summarize token=private-value",
});
async function role(code: string, permissionCodes: string[]) {
  const response = await admin.json("/api/roles", "POST", {
    code,
    name: code,
    dataScope: code === "daily_bot" ? DATA_SCOPES.DEPT : DATA_SCOPES.ALL,
    permissionCodes,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
}

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    mail,
    agent: { adapter },
    webhooks: { urlValidation: { allowPrivateTargets: true } },
  });
  admin = await h.signIn("admin", "Admin123!");
  const bot = await admin.json("/api/service-accounts", "POST", {
    username: "daily-bot",
    name: "Daily Bot",
    email: "bot@example.test",
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [
      await role("daily_bot", [
        PERMISSIONS.AGENT_CHAT,
        PERMISSIONS.SYSTEM_NOTICE_CREATE,
        PERMISSIONS.SYSTEM_NOTICE_LIST,
        PERMISSIONS.SYSTEM_USER_LIST,
      ]),
    ],
  });
  expect(bot.status).toBe(201);
  serviceAccountId = ((await bot.json()) as { id: string }).id;
  user = await h.createUser({
    username: "scheduler",
    name: "Scheduler",
    email: "scheduler@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const roleId = await role("scheduler", [
    PERMISSIONS.MONITOR_JOB_LIST,
    PERMISSIONS.MONITOR_JOB_CREATE,
    PERMISSIONS.MONITOR_JOB_UPDATE,
    PERMISSIONS.MONITOR_JOB_RUN,
  ]);
  await admin.json("/api/users/" + user.id, "PATCH", { roleIds: [roleId] });
  operator = await h.signIn("scheduler", "Password123!");
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => h?.dispose());

it("advertises agent.run and rejects incomplete or unrecognized configuration", async () => {
  expect(await (await admin.request(jobs + "/handlers")).json()).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ handlerKey: "agent.run" })]),
  });
  const base = { agentSlug: "copilot", prompt: "Report" };
  for (const payload of [
    base,
    { ...base, serviceAccountId: "x", prompt: " " },
    { ...base, serviceAccountId: "x", delivery: { webhook: { url: "https://example.org" } } },
  ]) {
    expect((await admin.json(jobs, "POST", { ...job, payload })).status).toBe(400);
  }
});

it("limits choices and every execution entry point to governable Service Accounts", async () => {
  const options = jobs + "/agent-options";
  expect(await (await admin.request(options)).json()).toMatchObject({
    agents: [{ slug: "copilot" }],
    serviceAccounts: [{ id: serviceAccountId, agentSlugs: ["copilot"] }],
    recipients: expect.arrayContaining([
      { id: h.seeded!.superAdminUserId, name: expect.any(String) },
    ]),
  });
  expect(await (await operator.request(options)).json()).toMatchObject({ serviceAccounts: [] });
  const body = { ...job, payload: payload() };
  for (const id of [user.id, h.seeded!.superAdminUserId]) {
    expect(
      (await admin.json(jobs, "POST", { ...job, payload: { ...payload(), serviceAccountId: id } }))
        .status,
    ).toBe(403);
  }
  const created = await admin.json(jobs, "POST", body);
  expect(created.status).toBe(201);
  const path = jobs + "/" + ((await created.json()) as { id: number }).id;
  expect((await admin.json(path, "PUT", body)).status).toBe(200);
  const imp = await admin.json("/api/users/" + user.id + "/impersonate", "POST");
  expect(imp.status).toBe(200);
  for (const session of [operator, createTestSession(h.app, imp.headers.getSetCookie())]) {
    expect((await session.json(jobs, "POST", { ...body, name: "Escalation" })).status).toBe(403);
    expect((await session.json(path, "PATCH", { remark: "Change" })).status).toBe(403);
    expect((await session.json(path, "PUT", body)).status).toBe(403);
    expect((await session.json(path + "/status", "PATCH", { status: "enabled" })).status).toBe(403);
    expect((await session.json(path + "/run", "POST")).status).toBe(403);
  }
});

it("checks live Service Account status again after a job has been saved", async () => {
  const id = await createJob("Suspend binding");
  const status = "/api/users/" + serviceAccountId + "/status";
  expect((await admin.json(status, "POST", { banned: true })).status).toBe(200);
  try {
    expect(await (await admin.request(jobs + "/agent-options")).json()).toMatchObject({
      serviceAccounts: [],
    });
    expect((await admin.json(jobs + "/" + id + "/run", "POST")).status).toBe(403);
  } finally {
    expect((await admin.json(status, "POST", { banned: false })).status).toBe(200);
  }
});

async function createJob(name: string, config: Record<string, unknown> = {}) {
  const response = await admin.json(jobs, "POST", {
    ...job,
    name,
    retryAttempts: 1,
    payload: payload(),
    ...config,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: number }).id;
}

it("records the binding in the Audit Log without storing the prompt or delivery content", async () => {
  const jobId = await createJob("Audit", {
    payload: {
      ...payload(),
      delivery: {
        notice: { enabled: true, title: "Confidential subject", recipientUserIds: [user.id] },
      },
    },
  });
  const { items } = (await (
    await admin.request("/api/logs/audit?action=monitor:job:create")
  ).json()) as { items: { id: number; statusCode: number }[] };
  const entry = items.find((item) => item.statusCode === 201)!;
  const detail = await (await admin.request("/api/logs/audit/" + entry.id)).json();
  expect(detail).toMatchObject({
    payload: {
      after: {
        id: jobId,
        payload: { agentSlug: "copilot", serviceAccountId, channels: ["notice"] },
      },
    },
  });
  expect(JSON.stringify(detail)).not.toMatch(/private-value|Confidential subject|Summarize/);
});

async function finishedLog(jobId: number) {
  let id: number | undefined;
  await waitForCondition(async () => {
    const response = await admin.request("/api/monitor/job-logs?jobId=" + jobId);
    const { items } = (await response.json()) as { items: { id: number; status: string }[] };
    id = items.find((item) => ["success", "failed"].includes(item.status))?.id;
    return Boolean(id);
  }, 10000);
  return (await (await admin.request("/api/monitor/job-logs/" + id)).json()) as {
    id: number;
    runId: string;
    threadId: string;
    status: string;
    resultSummary: string;
  };
}

it("links a manual Job Log to the Service Account's Agent Run and delivers only to the selected inbox", async () => {
  adapter.setResponses([{ text: "Report ready. Call 13812348888" }]);
  const id = await createJob("Manual", {
    payload: {
      ...payload(),
      delivery: {
        notice: {
          enabled: true,
          title: "Private report",
          recipientUserIds: [h.seeded!.superAdminUserId],
        },
      },
    },
  });
  expect((await admin.json(jobs + "/" + id + "/run", "POST")).status).toBe(202);
  const log = await finishedLog(id);
  expect(log).toMatchObject({
    status: "success",
    triggerType: "MANUAL",
    runId: expect.any(String),
    threadId: expect.any(String),
    resultSummary: expect.stringContaining("Report ready"),
  });
  expect(log.resultSummary).not.toContain("13812348888");
  expect(await (await admin.request("/api/agents/runs/" + log.runId)).json()).toMatchObject({
    jobLogId: log.id,
    threadId: log.threadId,
    userId: serviceAccountId,
    status: "completed",
  });
  const inbox = (await (await admin.request("/api/notices/inbox")).json()) as {
    items: { id: number; title: string }[];
  };
  const notice = inbox.items.find((x) => x.title === "Private report");
  expect(notice).toBeDefined();
  const other = operator;
  expect((await other.request("/api/notices/inbox/" + notice!.id)).status).toBe(404);
  expect(await (await other.request("/api/notices/inbox")).text()).not.toContain("Private report");
});

it("dispatches a signed summary on a Cron tick and isolates missing email configuration", async () => {
  let received: { body: string; signature: string } | undefined;
  const server = createServer((req, res) => {
    void text(req).then(
      (body) => {
        received = { body, signature: String(req.headers[WEBHOOK_HEADERS.SIGNATURE]) };
        res.end("ok");
      },
      () => res.destroy(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listening port");
    const sub = await admin.json("/api/webhooks", "POST", {
      name: "Agent reports",
      url: "http://127.0.0.1:" + address.port + "/hook",
      events: ["agent.run.completed"],
      maxAttempts: 1,
      timeoutMs: 5000,
    });
    expect(sub.status).toBe(201);
    const { signingSecret } = (await sub.json()) as { signingSecret: string };
    adapter.setResponses([{ text: "Scheduled result" }]);
    const id = await createJob("Cron", {
      cronExpression: "* * * * * *",
      status: "enabled",
      payload: {
        ...payload(),
        delivery: {
          webhook: { enabled: true },
          email: { enabled: true, recipientUserIds: [user.id] },
        },
      },
    });
    try {
      const log = await finishedLog(id);
      expect(log).toMatchObject({
        triggerType: "SCHEDULED",
        status: "success",
        resultSummary: expect.stringMatching(/邮件|email/i),
      });
      await waitForCondition(() => Boolean(received), 5000);
      expect(verifyWebhookSignature(signingSecret, received!.signature, received!.body)).toBe(true);
      expect(JSON.parse(received!.body)).toMatchObject({
        event: "agent.run.completed",
        data: { jobId: id, runId: log.runId, summary: "Scheduled result" },
      });
      expect(received!.body).not.toContain("private-value");
    } finally {
      await admin.json(jobs + "/" + id + "/status", "PATCH", { status: "paused" });
    }
  } finally {
    await server[Symbol.asyncDispose]();
  }
});

async function manual(name: string, config: Record<string, unknown> = {}) {
  const id = await createJob(name, config);
  expect((await admin.json(jobs + "/" + id + "/run", "POST")).status).toBe(202);
  return finishedLog(id);
}
it("notifies eligible humans and resumes an approved write as the Service Account", async () => {
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: "createNoticeDraft",
          input: {
            title: "Needs approval",
            noticeType: "notice",
            content: "Initial draft content.",
          },
        },
      ],
    },
  ]);
  const log = await manual("Approval", {
    timeoutMs: 5000,
    payload: {
      ...payload(),
      delivery: {
        notice: { enabled: true, recipientUserIds: [h.seeded!.superAdminUserId, user.id] },
      },
    },
  });
  expect(log).toMatchObject({
    status: "success",
    resultSummary: expect.stringMatching(/审批|approval/i),
  });
  expect(await (await admin.request("/api/agents/runs/" + log.runId)).json()).toMatchObject({
    status: "interrupted",
    pendingInterruptCount: 1,
    interrupts: [{ status: "pending", toolName: "createNoticeDraft" }],
  });
  const inbox = "/api/agents/approvals";
  await waitForCondition(async () =>
    (await (await admin.request("/api/notices/inbox")).text()).includes("createNoticeDraft"),
  );
  expect(await (await operator.request("/api/notices/inbox")).text()).not.toContain(
    "createNoticeDraft",
  );
  const { items } = (await (await admin.request(inbox + "?status=pending")).json()) as {
    items: { interruptId: string; jobLogId: number }[];
  };
  const item = items.find((row) => row.jobLogId === log.id)!;
  expect(item).toMatchObject({ runId: log.runId, notifiedAt: expect.any(String) });
  // A human with the exact tool Permission still cannot inspect a Service Account outside Data Scope.
  const roleRes = await admin.json("/api/roles", "POST", {
    name: "Self reviewer",
    code: "self_reviewer",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_RUN_LIST, PERMISSIONS.SYSTEM_NOTICE_CREATE],
  });
  const reviewer = await h.createUser({
    username: "selfreview",
    name: "Self reviewer",
    email: "review@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const roleId = ((await roleRes.json()) as { id: number }).id;
  expect(
    (await admin.json("/api/users/" + reviewer.id, "PATCH", { roleIds: [roleId] })).status,
  ).toBe(200);
  const limited = await h.signIn("selfreview", "Password123!");
  expect(await (await limited.request(inbox)).json()).toMatchObject({ total: 0, items: [] });
  expect((await limited.request(inbox + "/" + item.interruptId)).status).toBe(404);
  expect(
    (
      await limited.json(inbox + "/" + item.interruptId + "/decide", "POST", {
        decision: "approve",
      })
    ).status,
  ).toBe(404);
  expect(
    (await admin.json(inbox + "/" + item.interruptId + "/decide", "POST", { decision: "approve" }))
      .status,
  ).toBe(202);
  await waitForCondition(
    async () =>
      (
        (await (await admin.request("/api/agents/runs/" + log.runId)).json()) as {
          pendingInterruptCount: number;
        }
      ).pendingInterruptCount === 0,
  );
  expect(await (await admin.request("/api/agents/runs/" + log.runId)).json()).toMatchObject({
    userId: serviceAccountId,
    jobLogId: log.id,
    interrupts: [
      { status: "resolved", decision: "approved", approverId: h.seeded!.superAdminUserId },
    ],
  });
  expect(await (await admin.request("/api/notices?keyword=Needs%20approval")).json()).toMatchObject(
    { total: 1 },
  );
});

it("uses the Service Account Data Scope for a discovered tool", async () => {
  const dept = await admin.json("/api/departments", "POST", {
    name: "Elsewhere",
    parentId: h.seeded!.rootDepartment.id,
  });
  const { id: deptId } = (await dept.json()) as { id: number };
  const outside = await h.createUser({
    username: "outside",
    name: "Outside",
    email: "outside@example.test",
    password: "Password123!",
    deptId,
  });
  expect(
    (await admin.json("/api/users/" + outside.id + "/status", "POST", { banned: true })).status,
  ).toBe(200);
  let count: unknown;
  adapter.setResponses([
    {
      toolCalls: [
        { name: "__lazy__tool__discovery__", input: { toolNames: ["countBannedUsers"] } },
      ],
    },
    { toolCalls: [{ name: "countBannedUsers", input: { deptId } }] },
    ({ request }) => {
      count = request.messages.findLast((m) => m.role === "tool")?.content;
      return { text: "Checked" };
    },
  ]);
  expect((await manual("Scoped report")).status).toBe("success");
  expect(count).toBe('{"count":0}');
});

it("charges the Service Account request quota and rejects the next turn before inference", async () => {
  const quota = await admin.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: serviceAccountId,
    metricCode: "ai.requests",
    period: "month",
    limit: 1,
  });
  expect(quota.status).toBe(201);
  const { id } = (await quota.json()) as { id: number };
  try {
    adapter.setResponses([{ text: "Within budget" }]);
    expect((await manual("Metered")).status).toBe("success");
    const calls = adapter.state.callCount;
    expect(await manual("Exhausted")).toMatchObject({
      status: "failed",
      resultSummary: expect.stringMatching(/配额|quota/i),
    });
    expect(adapter.state.callCount).toBe(calls);
  } finally {
    await admin.json("/api/metering/quotas/" + id, "DELETE");
  }
});

it("aborts inference when the Scheduled Job times out", async () => {
  let observed: AbortSignal | undefined;
  adapter.setResponses([
    async ({ request }) => {
      const signal = request.request!.signal!;
      observed = signal;
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "Late" };
    },
  ]);
  const log = await manual("Timeout", { timeoutMs: 1000 });
  expect(log.status).toBe("failed");
  expect(observed?.aborted).toBe(true);
  await expect
    .poll(
      async () =>
        (
          (await (await admin.request("/api/agents/runs/" + log.runId)).json()) as {
            status: string;
          }
        ).status,
    )
    .toBe("aborted");
});

it("does not retry a completed turn if delivery exhausts the remaining time", async () => {
  acceptMail = true;
  try {
    adapter.setResponses([{ text: "Ready for delivery" }]);
    const log = await manual("Slow delivery", {
      timeoutMs: 1500,
      payload: {
        ...payload(),
        delivery: { email: { enabled: true, recipientUserIds: [user.id] } },
      },
    });
    expect(mailSignal?.aborted).toBe(true);
    expect(log).toMatchObject({
      status: "success",
      resultSummary: expect.stringMatching(/Ready for delivery[\s\S]*(投递|delivery)/i),
    });
    expect(await (await admin.request("/api/agents/runs/" + log.runId)).json()).toMatchObject({
      status: "completed",
    });
  } finally {
    acceptMail = false;
  }
});
