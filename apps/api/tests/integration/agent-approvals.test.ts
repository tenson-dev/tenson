import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import type { MailMessage } from "../../src/lib/infra/mail";
import { expireApprovals } from "../../src/modules/agent/approvals/cleanup";
import { agentTurn } from "../support/agent-turn";
import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  type TestSession,
  waitForCondition,
} from "../support/harness";

const adapter = fakeText();
const mail: MailMessage[] = [];
let h: ApiTestHarness;
let admin: TestSession;
const path = "/api/agents/approvals";
const chat = "/api/agents/copilot/chat";
beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: { adapter, sampleRate: 0 },
    mail: {
      provider: "smtp",
      degraded: false,
      async sendMail(message) {
        mail.push(message);
        return { provider: "smtp", degraded: false, delivered: true };
      },
    },
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  admin = await h.signIn("admin", "Admin123!");
});
afterAll(async () => h?.dispose());
const draft = { title: "Approval draft", noticeType: "notice", content: "token=private-value" };
async function propose(id: string, session = admin) {
  adapter.setResponses([{ toolCalls: [{ id, name: "createNoticeDraft", input: draft }] }]);
  const response = await session.json(chat, "POST", agentTurn("thread-" + id, id));
  expect(response.status).toBe(200);
  await response.text();
  const result = await session.request(path + "?status=pending");
  expect(result.status).toBe(200);
  const { items } = (await result.json()) as { items: { runId: string; interruptId: string }[] };
  return items.find((x) => x.runId === id)!.interruptId;
}
it("shows the owner's redacted pending approvals with the same deadline as the Agent Run", async () => {
  const id = await propose("inbox");
  const detail = (await (await admin.request(path + "/" + id)).json()) as { expiresAt: string };
  expect(detail).toMatchObject({
    threadId: "thread-inbox",
    status: "pending",
    toolName: "createNoticeDraft",
    notifiedAt: null,
    expiresAt: expect.any(String),
  });
  expect(JSON.stringify(detail)).not.toContain("private-value");
  expect(await (await admin.request("/api/agent/runs/inbox")).json()).toMatchObject({
    interrupts: [{ expiresAt: detail.expiresAt, notifiedAt: null }],
    toolCalls: [
      {
        interruptId: id,
        riskLevel: "write",
        status: "interrupted",
        argsSummary: { content: "token=[REDACTED]" },
      },
    ],
  });
});

it("validates edits and resumes one write when two approval requests race", async () => {
  const id = await propose("race");
  const decide = path + "/" + id + "/decide";
  expect(
    (
      await admin.json(decide, "POST", {
        decision: "approve",
        editedArgs: { title: "Missing content" },
      })
    ).status,
  ).toBe(400);
  const editedArgs = { ...draft, title: "Only once", content: "Reviewed" };
  const submit = () =>
    admin.json(decide, "POST", { decision: "approve", editedArgs, reason: "Reviewed" });
  const responses = await Promise.all([submit(), submit()]);
  expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([202, 409]);
  await waitForCondition(async () => {
    const result = (await (await admin.request("/api/notices?keyword=Only%20once")).json()) as {
      total: number;
    };
    const run = (await (await admin.request("/api/agent/runs/race")).json()) as {
      pendingInterruptCount: number;
    };
    return result.total === 1 && run.pendingInterruptCount === 0;
  });
  expect(await (await admin.request("/api/agent/runs/race")).json()).toMatchObject({
    interrupts: [
      {
        status: "resolved",
        decision: "approved",
        decisionReason: "Reviewed",
        editedArgs,
        approverId: h.seeded!.superAdminUserId,
      },
    ],
  });
  const calls = schema.agentRunToolCalls;
  const evidence = await h.db.select().from(calls).where(eq(calls.interruptId, id));
  expect(evidence).toHaveLength(2);
  expect(evidence).toContainEqual(
    expect.objectContaining({ status: "completed", argsSummary: editedArgs }),
  );
  expect((await submit()).status).toBe(409);
});

it("delivers a private, redacted reminder when a durable chat disconnects", async () => {
  adapter.setResponses([
    { toolCalls: [{ id: "offline", name: "createNoticeDraft", input: draft }] },
  ]);
  const controller = new AbortController();
  const response = await admin.request(chat, {
    method: "POST",
    signal: controller.signal,
    headers: { "X-Agent-Delivery": "durable", "Content-Type": "application/json" },
    body: JSON.stringify(agentTurn("offline-thread", "offline")),
  });
  controller.abort();
  await response.text().catch(() => undefined);
  await waitForCondition(() => mail.length === 1);
  expect(mail[0]).toMatchObject({
    subject: expect.stringContaining("createNoticeDraft"),
    text: expect.stringContaining("/agent/runs?view=approvals"),
    sensitiveContent: true,
  });
  expect(mail[0]!.text).not.toContain("private-value");
  const pendingMine = (await (await admin.request("/api/agent/approvals/pending-mine")).json()) as {
    items: { toolName: string }[];
  };
  expect(pendingMine.items.some((item) => item.toolName === "createNoticeDraft")).toBe(true);
  const inboxText = await (await admin.request("/api/notices/inbox")).text();
  expect(inboxText).not.toContain("createNoticeDraft");
  expect(await (await admin.request("/api/agent/runs/offline")).json()).toMatchObject({
    interrupts: [{ notifiedAt: expect.any(String) }],
  });
});

it("blocks expired decisions immediately and audits the scheduled cancellation", async () => {
  const id = await propose("expiry");
  await h.db
    .update(schema.agentInterrupts)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.agentInterrupts.interruptId, id));
  expect(
    (await admin.json(path + "/" + id + "/decide", "POST", { decision: "approve" })).status,
  ).toBe(409);
  expect(
    (
      await admin.json(
        chat,
        "POST",
        {
          ...agentTurn("thread-expiry", "late"),
          resume: [
            { interruptId: id, status: "resolved", payload: { approved: true, payload: {} } },
          ],
        },
        { "Idempotency-Key": "late" },
      )
    ).status,
  ).toBe(409);
  expect(await (await admin.request(path + "?status=expired")).json()).toMatchObject({
    items: [{ interruptId: id }],
  });
  const { items } = (await (await admin.request("/api/monitor/jobs")).json()) as {
    items: { handlerKey: string; id: number }[];
  };
  const cleanup = items.find((job) => job.handlerKey === "cleanup-expired-agent-approvals");
  expect(cleanup).toBeDefined();
  expect((await admin.json("/api/monitor/jobs/" + cleanup!.id + "/run", "POST")).status).toBe(202);
  await waitForCondition(
    async () =>
      ((await (await admin.request("/api/agent/runs/expiry")).json()) as { status: string })
        .status === "aborted",
  );
  expect(await (await admin.request("/api/agent/runs/expiry")).json()).toMatchObject({
    interrupts: [{ decision: "expired", status: "cancelled", resolvedAt: expect.any(String) }],
  });
  expect(await (await admin.request("/api/logs/audit?interruptId=" + id)).json()).toMatchObject({
    items: [{ action: "agent:approval:expire" }],
  });
});

it("isolates interactive approvals, blocks impersonation and rechecks live Permission on rejection", async () => {
  const roles = "/api/roles";
  const grant = async (code: string, write: boolean) => {
    const role = await admin.json(roles, "POST", {
      name: code,
      code,
      dataScope: DATA_SCOPES.ALL,
      permissionCodes: [
        PERMISSIONS.AGENT_RUN_LIST,
        PERMISSIONS.AGENT_CHAT,
        ...(write ? [PERMISSIONS.SYSTEM_NOTICE_CREATE] : []),
      ],
    });
    expect(role.status).toBe(201);
    return ((await role.json()) as { id: number }).id;
  };
  const user = await h.createUser({
    name: "Reviewer",
    username: "reviewer",
    email: "reviewer@example.test",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const grantRole = async (id: number) =>
    expect((await admin.json("/api/users/" + user.id, "PATCH", { roleIds: [id] })).status).toBe(
      200,
    );
  const write = await grant("review_write", true);
  await grantRole(write);
  const owner = await h.signIn("reviewer", "Password123!");
  const id = await propose("isolated", owner);
  const endpoint = path + "/" + id;
  const reject = (session: TestSession) =>
    session.json(endpoint + "/decide", "POST", { decision: "reject", reason: "Duplicate" });
  expect((await admin.request(endpoint)).status).toBe(404);
  expect((await reject(admin)).status).toBe(404);
  expect(await (await admin.request(path)).text()).not.toContain(id);
  const imp = await admin.json("/api/users/" + user.id + "/impersonate", "POST");
  expect(imp.status).toBe(200);
  expect((await reject(createTestSession(h.app, imp.headers.getSetCookie()))).status).toBe(403);
  await grantRole(await grant("review_read", false));
  expect((await reject(owner)).status).toBe(403);
  await grantRole(write);
  adapter.setResponses([{ text: "Rejected." }]);
  expect((await reject(owner)).status).toBe(202);
  await waitForCondition(
    async () =>
      (
        (await (await admin.request("/api/agent/runs/isolated")).json()) as {
          pendingInterruptCount: number;
        }
      ).pendingInterruptCount === 0,
  );
  expect(await (await owner.request(endpoint)).json()).toMatchObject({
    status: "resolved",
    decision: "rejected",
    decisionReason: "Duplicate",
  });
  expect((await reject(owner)).status).toBe(409);
});

it.each(["expire", "resume"])("keeps a partial batch pending until %s", async (outcome) => {
  const runId = "batch-" + outcome;
  adapter.setResponses([
    {
      toolCalls: ["first", "second"].map((id) => ({
        id: runId + "-" + id,
        name: "createNoticeDraft",
        input: { ...draft, title: runId + " " + id },
      })),
    },
  ]);
  const response = await admin.json(chat, "POST", agentTurn("thread-" + runId, runId));
  await response.text();
  const run = async () =>
    (await (await admin.request("/api/agent/runs/" + runId)).json()) as {
      pendingInterruptCount: number;
      interrupts: { interruptId: string; originalArgs: { title: string } }[];
    };
  const { interrupts } = await run();
  expect(interrupts).toHaveLength(2);
  const decide = async (name: string, decision: "approve" | "reject") => {
    const item = interrupts.find((entry) => entry.originalArgs.title === runId + " " + name)!;
    expect(
      (await admin.json(path + "/" + item.interruptId + "/decide", "POST", { decision })).status,
    ).toBe(202);
  };
  const drafts = async () => (await admin.request("/api/notices?keyword=" + runId)).json();
  await decide("first", "approve");
  const mine = (await (await admin.request("/api/agent/approvals/pending-mine")).json()) as {
    items: { runId: string }[];
  };
  expect(mine.items.filter((entry) => entry.runId === runId)).toHaveLength(1);
  expect(await run()).toMatchObject({
    status: "interrupted",
    finishedAt: null,
    durationMs: null,
    pendingInterruptCount: 2,
  });
  expect(await drafts()).toMatchObject({ total: 0 });
  if (outcome === "expire") {
    await h.db
      .update(schema.agentInterrupts)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.agentInterrupts.runId, runId));
    await expireApprovals(h.db, new AbortController().signal);
  } else {
    await decide("second", "reject");
    await waitForCondition(async () => (await run()).pendingInterruptCount === 0);
  }
  const expired = outcome === "expire";
  const completedRun = {
    status: "completed",
    finishedAt: expect.any(String),
    durationMs: expect.any(Number),
    approvedInterruptCount: 1,
    rejectedInterruptCount: 1,
  };
  const abortedRun = {
    status: "aborted",
    pendingInterruptCount: 0,
    interrupts: [
      { status: "cancelled", decision: "expired" },
      { status: "cancelled", decision: "expired" },
    ],
  };
  expect(await run()).toMatchObject(expired ? abortedRun : completedRun);
  const waiting = await admin.request("/api/agent/runs?status=interrupted&keyword=" + runId);
  expect(await waiting.json()).toMatchObject({ total: 0 });
  expect(await drafts()).toMatchObject(
    expired
      ? { total: 0 }
      : {
          total: 1,
          items: [{ title: runId + " first" }],
        },
  );
});
