import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { createParser } from "eventsource-parser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { agentTurn } from "../support/agent-turn";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";

const chatPath = "/api/agents/copilot/chat";
const adapter = fakeText();
let h: ApiTestHarness;
let admin: TestSession;
let bob: TestSession;

async function pendingInterruptIds(session: TestSession, threadId: string) {
  const history = (await (
    await session.request(`${chatPath}?threadId=${encodeURIComponent(threadId)}`)
  ).json()) as {
    interrupts: { pending: Array<{ id: string }> } | null;
  };
  return history.interrupts?.pending.map(({ id }) => id) ?? [];
}

function extractAssistantText(sse: string) {
  let text = "";
  createParser({
    onEvent: ({ data }) => {
      const chunk = JSON.parse(data) as { type: string; delta?: string };
      if (chunk.type === "TEXT_MESSAGE_CONTENT") text += chunk.delta ?? "";
    },
  }).feed(sse);
  return text;
}

async function getTranscript(session: TestSession, threadId: string) {
  const res = await session.request(`${chatPath}?threadId=${encodeURIComponent(threadId)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as {
    messages: Array<{
      id: string;
      role: string;
      parts: Array<{ type: string; content?: string }>;
      metadata?: Record<string, unknown>;
    }>;
  };
}

function messageText(msg: { parts: Array<{ type: string; content?: string }> }) {
  return msg.parts
    .filter((p) => p.type === "text")
    .map((p) => p.content ?? "")
    .join("");
}

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: {
      adapter,
      sampleRate: 0,
    },
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  admin = await h.signIn("admin", "Admin123!");
  const roleRes = await admin.json("/api/roles", "POST", {
    name: "Retry Chat Only",
    code: "retry_chat_only",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  expect(roleRes.status).toBe(201);
  const { id: roleId } = (await roleRes.json()) as { id: number };
  const user = await h.createUser({
    name: "Bob Retry",
    username: "bob_retry",
    email: "bob-retry@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect((await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  bob = await h.signIn("bob_retry", "Password123!");
});

afterAll(async () => h?.dispose());

it("regenerates the latest assistant reply with parentRunId provenance, Redis replay, and AI Metering", async () => {
  const threadId = "regen-thread";
  adapter.setResponses([{ text: "First draft answer." }, { text: "Regenerated better answer." }]);

  const initial = agentTurn(threadId, "regen-run-1");
  initial.messages[0]!.content = "Explain RBAC briefly.";
  const res1 = await admin.json(chatPath, "POST", initial);
  expect(res1.status).toBe(200);
  const stream1 = await res1.text();
  expect(stream1).toContain("RUN_FINISHED");
  expect(extractAssistantText(stream1)).toContain("First draft answer.");

  const usageBefore = (
    await h.db
      .select()
      .from(schema.usageEvents)
      .where(eq(schema.usageEvents.metricCode, "ai.requests"))
  ).length;

  const res2 = await admin.json(chatPath, "POST", {
    threadId,
    runId: "regen-run-2",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "regenerate", targetMessageId: "user-regen-run-1" },
    messages: [{ id: "user-regen-run-1", role: "user", content: "ignored client override" }],
  });
  expect(res2.status).toBe(200);
  const stream2 = await res2.text();
  expect(stream2).toContain("RUN_FINISHED");
  expect(extractAssistantText(stream2)).toContain("Regenerated better answer.");

  // Durable replay from Redis works for the regenerated run.
  const replay = await admin.request(`${chatPath}?runId=regen-run-2&offset=-1`);
  expect(replay.status).toBe(200);
  expect(await replay.text()).toContain("Regenerated better answer.");

  // Active transcript keeps authoritative original user text and replaces assistant reply.
  const transcript = await getTranscript(admin, threadId);
  expect(transcript.messages.map((m) => [m.role, messageText(m)])).toEqual([
    ["user", "Explain RBAC briefly."],
    ["assistant", "Regenerated better answer."],
  ]);

  // Historical agent_runs are retained and linked via parentRunId.
  const runs = await h.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.threadId, threadId));
  const byId = new Map(runs.map((r) => [r.runId, r]));
  expect(byId.get("regen-run-1")?.status).toBe("completed");
  expect(byId.get("regen-run-2")?.status).toBe("completed");
  expect(byId.get("regen-run-2")).toMatchObject({
    parentRunId: "regen-run-1",
    originThreadId: threadId,
    definitionVersionNumber: 1,
    authzSnapshot: { authChannel: "session", userId: h.seeded!.superAdminUserId },
  });

  // AI Metering recorded the regenerated run.
  await expect
    .poll(
      async () =>
        (
          await h.db
            .select()
            .from(schema.usageEvents)
            .where(eq(schema.usageEvents.metricCode, "ai.requests"))
        ).length,
    )
    .toBeGreaterThan(usageBefore);
});

it("edits an earlier user message, redacts content, truncates following turns, and links parentRunId", async () => {
  const threadId = "edit-thread";
  adapter.setResponses([
    { text: "Answer 1." },
    { text: "Answer 2." },
    { text: "Revised answer 1." },
  ]);

  const turn1 = agentTurn(threadId, "edit-run-1");
  turn1.messages[0]!.content = "Original question 1.";
  expect(await (await admin.json(chatPath, "POST", turn1)).text()).toContain("RUN_FINISHED");

  const turn2 = agentTurn(threadId, "edit-run-2");
  turn2.messages[0]!.content = "Follow-up question 2.";
  expect(await (await admin.json(chatPath, "POST", turn2)).text()).toContain("RUN_FINISHED");

  // Regenerating an older turn is rejected with 409 NOT_LATEST_TURN.
  const staleRegen = await admin.json(chatPath, "POST", {
    threadId,
    runId: "edit-bad-regen",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "regenerate", targetMessageId: "user-edit-run-1" },
    messages: [{ id: "user-edit-run-1", role: "user", content: "Original question 1." }],
  });
  expect(staleRegen.status).toBe(409);
  expect(await staleRegen.json()).toMatchObject({ reasonCode: "NOT_LATEST_TURN" });

  // Edit turn 1 -> truncates turn 2 and replies anew (with redaction).
  const editRes = await admin.json(chatPath, "POST", {
    threadId,
    runId: "edit-run-3",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "user-edit-run-1" },
    messages: [
      { id: "user-edit-run-1", role: "user", content: "Updated question sk-secretvalue123456" },
    ],
  });
  expect(editRes.status).toBe(200);
  const editStream = await editRes.text();
  expect(editStream).toContain("RUN_FINISHED");
  expect(extractAssistantText(editStream)).toContain("Revised answer 1.");

  const transcript = await getTranscript(admin, threadId);
  expect(transcript.messages.map((m) => [m.role, messageText(m)])).toEqual([
    ["user", "Updated question [REDACTED]"],
    ["assistant", "Revised answer 1."],
  ]);

  // All 3 historical runs remain in agent_runs; edit-run-3 references edit-run-1.
  const runs = await h.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.threadId, threadId));
  const byId = new Map(runs.map((r) => [r.runId, r]));
  expect(byId.size).toBe(3);
  expect(byId.get("edit-run-1")?.status).toBe("completed");
  expect(byId.get("edit-run-2")?.status).toBe("completed");
  expect(byId.get("edit-run-3")?.parentRunId).toBe("edit-run-1");
});

it("blocks edit and regenerate with 409 on pending or committed write-operation approvals while allowing turns after", async () => {
  const target = await h.createUser({
    name: "Approval Target",
    username: "approval_target",
    email: "approval-target@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const threadId = "approval-boundary-thread";

  // Turn 1: plain read-only turn before approval.
  adapter.setResponses([{ text: "Initial context." }]);
  const t1 = agentTurn(threadId, "ab-run-1");
  t1.messages[0]!.content = "Check target user.";
  expect(await (await admin.json(chatPath, "POST", t1)).text()).toContain("RUN_FINISHED");

  // Turn 2: triggers a write-operation HITL approval interrupt (pending).
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: "updateUserStatus",
          id: "ab-call-1",
          input: { id: target.id, username: "approval_target", banned: true },
        },
      ],
    },
    { text: "Target user disabled." },
  ]);
  const t2 = agentTurn(threadId, "ab-run-2");
  t2.messages[0]!.content = "Disable target user.";
  const res2 = await admin.json(chatPath, "POST", t2);
  expect(res2.status).toBe(200);
  const sse2 = await res2.text();
  expect(sse2).toContain("tool-approval");
  const [approvalId] = await pendingInterruptIds(admin, threadId);
  expect(approvalId).toBeTruthy();

  // While pending: BOTH edit (turn 1) and regenerate (turn 2) return 409 without mutating snapshot.
  const pendingEdit = await admin.json(chatPath, "POST", {
    threadId,
    runId: "ab-pending-edit",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "user-ab-run-1" },
    messages: [{ id: "user-ab-run-1", role: "user", content: "Tamper before pending approval" }],
  });
  expect(pendingEdit.status).toBe(409);
  expect(await pendingEdit.json()).toMatchObject({ reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });

  const pendingRegen = await admin.json(chatPath, "POST", {
    threadId,
    runId: "ab-pending-regen",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "regenerate", targetMessageId: "user-ab-run-2" },
    messages: [{ id: "user-ab-run-2", role: "user", content: "Disable target user." }],
  });
  expect(pendingRegen.status).toBe(409);
  expect(await pendingRegen.json()).toMatchObject({ reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });

  // Approve and commit the write operation.
  const resumeRes = await admin.json(
    chatPath,
    "POST",
    {
      threadId,
      runId: "ab-run-2-resume",
      context: [],
      tools: [],
      state: {},
      forwardedProps: {},
      messages: [],
      resume: [
        {
          interruptId: approvalId!,
          status: "resolved",
          payload: {
            approved: true,
            editedArgs: {
              id: target.id,
              username: "approval_target",
              banned: true,
              banReason: "Security audit",
            },
            payload: { reason: "Security audit" },
          },
        },
      ],
    },
    { "Idempotency-Key": "ab-approve-1" },
  );
  expect(resumeRes.status).toBe(200);
  expect(await resumeRes.text()).toContain("RUN_FINISHED");

  // GET snapshot marks the committed approval boundary message.
  const afterCommit = await getTranscript(admin, threadId);
  expect(
    afterCommit.messages.some(
      (m) => m.role === "assistant" && m.metadata?.approvalBoundary === true,
    ),
  ).toBe(true);

  // Editing turn 1 (before approval) or turn 2 (contains approval) is blocked with 409.
  for (const [runId, targetMessageId] of [
    ["ab-blocked-t1", "user-ab-run-1"],
    ["ab-blocked-t2", "user-ab-run-2"],
  ] as const) {
    const blocked = await admin.json(chatPath, "POST", {
      threadId,
      runId,
      context: [],
      tools: [],
      state: {},
      forwardedProps: { action: "edit", targetMessageId },
      messages: [{ id: targetMessageId, role: "user", content: "Rewrite history" }],
    });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toMatchObject({ reasonCode: "APPROVAL_BOUNDARY_CONFLICT" });
  }

  // Turn 3 after the committed approval CAN be regenerated and edited cleanly.
  adapter.setResponses([
    { text: "Summary v1." },
    { text: "Summary v2." },
    { text: "Edited summary." },
  ]);
  const t3 = agentTurn(threadId, "ab-run-3");
  t3.messages[0]!.content = "Summarize what happened.";
  expect(await (await admin.json(chatPath, "POST", t3)).text()).toContain("RUN_FINISHED");

  const regen3 = await admin.json(chatPath, "POST", {
    threadId,
    runId: "ab-run-3-regen",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "regenerate", targetMessageId: "user-ab-run-3" },
    messages: [{ id: "user-ab-run-3", role: "user", content: "Summarize what happened." }],
  });
  expect(regen3.status).toBe(200);
  expect(extractAssistantText(await regen3.text())).toContain("Summary v2.");

  const edit3 = await admin.json(chatPath, "POST", {
    threadId,
    runId: "ab-run-3-edit",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "user-ab-run-3" },
    messages: [{ id: "user-ab-run-3", role: "user", content: "Give a one-line summary." }],
  });
  expect(edit3.status).toBe(200);
  expect(extractAssistantText(await edit3.text())).toContain("Edited summary.");

  // Historical interrupts and runs remain intact.
  const interrupts = await h.db
    .select()
    .from(schema.agentInterrupts)
    .where(eq(schema.agentInterrupts.threadId, threadId));
  expect(interrupts).toHaveLength(1);
  expect(interrupts[0]?.status).toBe("resolved");
  expect(interrupts[0]?.decision).toBe("approved");

  const runs = await h.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.threadId, threadId));
  expect(runs.some((r) => r.runId === "ab-run-2")).toBe(true);
  expect(runs.some((r) => r.runId === "ab-run-2-resume")).toBe(true);
  expect(runs.some((r) => r.runId === "ab-run-3-regen" && r.parentRunId === "ab-run-3")).toBe(true);
});

it("allows editing a turn after a rejected write-operation approval", async () => {
  const target = await h.createUser({
    name: "Reject Target",
    username: "reject_target",
    email: "reject-target@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  const threadId = "reject-boundary-thread";
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: "updateUserStatus",
          id: "rj-call-1",
          input: { id: target.id, username: "reject_target", banned: true },
        },
      ],
    },
    { text: "Declined." },
    { text: "New reply after edit." },
  ]);
  const t1 = agentTurn(threadId, "rj-run-1");
  t1.messages[0]!.content = "Disable reject target.";
  const sse1 = await (await admin.json(chatPath, "POST", t1)).text();
  expect(sse1).toContain("tool-approval");
  const [approvalId] = await pendingInterruptIds(admin, threadId);
  expect(approvalId).toBeTruthy();

  const rejectRes = await admin.json(
    chatPath,
    "POST",
    {
      threadId,
      runId: "rj-run-1-reject",
      context: [],
      tools: [],
      state: {},
      forwardedProps: {},
      messages: [],
      resume: [
        {
          interruptId: approvalId!,
          status: "resolved",
          payload: { approved: false, payload: {} },
        },
      ],
    },
    { "Idempotency-Key": "rj-reject-1" },
  );
  expect(rejectRes.status).toBe(200);
  expect(await rejectRes.text()).toContain("RUN_FINISHED");

  const editRes = await admin.json(chatPath, "POST", {
    threadId,
    runId: "rj-run-2",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "user-rj-run-1" },
    messages: [{ id: "user-rj-run-1", role: "user", content: "Never mind, just list status." }],
  });
  expect(editRes.status).toBe(200);
  expect(extractAssistantText(await editRes.text())).toContain("New reply after edit.");
});

it("enforces cross-user isolation, impersonation blocking, strict input validation, and busy thread 409", async () => {
  const threadId = "iso-thread";
  adapter.setResponses([{ text: "Admin reply." }]);
  expect(
    await (await admin.json(chatPath, "POST", agentTurn(threadId, "iso-run-1"))).text(),
  ).toContain("RUN_FINISHED");

  // Cross-user isolation: bob cannot regenerate or edit admin's thread.
  const crossRegen = await bob.json(chatPath, "POST", {
    threadId,
    runId: "iso-bob-regen",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "regenerate", targetMessageId: "user-iso-run-1" },
    messages: [{ id: "user-iso-run-1", role: "user", content: "Hello" }],
  });
  expect(crossRegen.status).toBe(403);

  const crossEdit = await bob.json(chatPath, "POST", {
    threadId,
    runId: "iso-bob-edit",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "user-iso-run-1" },
    messages: [{ id: "user-iso-run-1", role: "user", content: "Hack" }],
  });
  expect(crossEdit.status).toBe(403);

  // Strict validation.
  const missingTarget = await admin.json(chatPath, "POST", {
    threadId,
    runId: "iso-bad-1",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit" },
    messages: [{ id: "user-iso-run-1", role: "user", content: "Updated" }],
  });
  expect(missingTarget.status).toBe(400);

  const targetWithoutAction = await admin.json(chatPath, "POST", {
    threadId,
    runId: "iso-bad-2",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { targetMessageId: "user-iso-run-1" },
    messages: [{ id: "user-iso-run-1", role: "user", content: "Updated" }],
  });
  expect(targetWithoutAction.status).toBe(400);

  const missingMsg = await admin.json(chatPath, "POST", {
    threadId,
    runId: "iso-bad-3",
    context: [],
    tools: [],
    state: {},
    forwardedProps: { action: "edit", targetMessageId: "does-not-exist" },
    messages: [{ id: "does-not-exist", role: "user", content: "Updated" }],
  });
  expect(missingMsg.status).toBe(409);
  expect(await missingMsg.json()).toMatchObject({ reasonCode: "MESSAGE_NOT_FOUND" });

  // Busy thread 409.
  const runningRunId = "iso-busy-run";
  await h.db.insert(schema.agentRuns).values({
    runId: runningRunId,
    threadId,
    status: "running",
    startedAt: Date.now(),
    details: { reserved: true },
  });
  try {
    const busy = await admin.json(chatPath, "POST", {
      threadId,
      runId: "iso-busy-attempt",
      context: [],
      tools: [],
      state: {},
      forwardedProps: { action: "regenerate", targetMessageId: "user-iso-run-1" },
      messages: [{ id: "user-iso-run-1", role: "user", content: "Hello" }],
    });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ reasonCode: "THREAD_BUSY" });
  } finally {
    await h.db.delete(schema.agentRuns).where(eq(schema.agentRuns.runId, runningRunId));
  }

  // Impersonation blocked.
  const bobUser = (
    await h.db.select().from(schema.sysUsers).where(eq(schema.sysUsers.username, "bob_retry"))
  )[0]!;
  const operator = await h.signIn("admin", "Admin123!");
  const impRes = operator.applyResponse(
    await operator.json(`/api/users/${bobUser.id}/impersonate`, "POST"),
  );
  expect(impRes.status).toBe(200);
  try {
    const blockedImp = await operator.json(chatPath, "POST", {
      threadId,
      runId: "iso-imp-regen",
      context: [],
      tools: [],
      state: {},
      forwardedProps: { action: "regenerate" },
      messages: [],
    });
    expect(blockedImp.status).toBe(403);
  } finally {
    operator.applyResponse(await operator.json("/api/sessions/stop-impersonating", "POST"));
  }
});
