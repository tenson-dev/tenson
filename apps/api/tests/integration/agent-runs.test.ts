import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createApiTestHarness,
  createTestSession,
  type ApiTestHarness,
  type TestSession,
} from "../support/harness";

interface AgentRunItem {
  runId: string;
  parentRunId: string | null;
  threadId: string;
  threadTitle: string;
  agentId: string;
  status: string;
  userId: string;
  userName: string | null;
  username: string | null;
  userArchived: boolean;
  deptId: number | null;
  deptName: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  traceId: string | null;
  interruptCount: number;
  pendingInterruptCount: number;
  approvedInterruptCount: number;
  rejectedInterruptCount: number;
  cancelledInterruptCount: number;
}

interface AgentRunListResponse {
  items: AgentRunItem[];
  total: number;
  page: number;
  pageSize: number;
}

interface AgentRunDetail extends AgentRunItem {
  traceUrl: string | null;
  interrupts: Array<{
    interruptId: string;
    runId: string;
    kind: string | null;
    toolCallId: string | null;
    toolName: string | null;
    status: string;
    originalArgs: unknown;
    editedArgs: unknown;
    decision: string | null;
    decisionReason: string | null;
    approverId: string | null;
    approverName: string | null;
    approverUsername: string | null;
    approverArchived: boolean;
    requestedAt: string;
    resolvedAt: string | null;
    decidedAt: string | null;
  }>;
}

const SECRET_CANARY_USER_MSG = "CANARY_PRIVATE_USER_TRANSCRIPT_9d4e7f";
const SECRET_CANARY_ASSISTANT_MSG = "CANARY_PRIVATE_ASSISTANT_REPLY_3a8c1b";
const PHOENIX_SECRET_KEY = "phoenix-super-secret-api-key-never-leak";
const PHOENIX_BASE_URL = "https://phoenix.example.test";

let h: ApiTestHarness;
let admin: TestSession;
let deptAManager: TestSession;
let selfUser: TestSession;
let noPermUser: TestSession;

let deptAId: number;
let deptBId: number;
let deptAUserId: string;
let deptBUserId: string;
let selfUserId: string;

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: {
      observers: {
        phoenix: {
          url: PHOENIX_BASE_URL,
          authorization: `Bearer ${PHOENIX_SECRET_KEY}`,
        },
      },
    },
  });

  admin = await h.signIn("admin", "Admin123!");
  const rootDeptId = h.seeded!.rootDepartment.id;

  const createDept = async (name: string) => {
    const res = await admin.json("/api/departments", "POST", { name, parentId: rootDeptId });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  };
  deptAId = await createDept("Engineering Alpha");
  deptBId = await createDept("Finance Beta");

  const createRole = async (
    code: string,
    dataScope: string,
    permissionCodes: readonly string[],
  ) => {
    const res = await admin.json("/api/roles", "POST", {
      name: code,
      code,
      dataScope,
      permissionCodes,
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  };

  const deptRoleId = await createRole("runs_dept_mgr", DATA_SCOPES.DEPT, [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_RUN_LIST,
  ]);
  const selfRoleId = await createRole("runs_self_only", DATA_SCOPES.SELF, [
    PERMISSIONS.AGENT_RUN_LIST,
  ]);
  const chatOnlyRoleId = await createRole("runs_no_perm", DATA_SCOPES.ALL, [
    PERMISSIONS.AGENT_CHAT,
  ]);

  const deptUser = await h.createUser({
    name: "Alice Alpha",
    username: "alice_alpha",
    email: "alice_alpha@example.com",
    password: "Password123!",
    deptId: deptAId,
  });
  deptAUserId = deptUser.id;
  expect(
    (await admin.json(`/api/users/${deptAUserId}`, "PATCH", { roleIds: [deptRoleId] })).status,
  ).toBe(200);
  deptAManager = await h.signIn("alice_alpha", "Password123!");

  const selfCreated = await h.createUser({
    name: "Sam Self",
    username: "sam_self",
    email: "sam_self@example.com",
    password: "Password123!",
    deptId: deptAId,
  });
  selfUserId = selfCreated.id;
  expect(
    (await admin.json(`/api/users/${selfUserId}`, "PATCH", { roleIds: [selfRoleId] })).status,
  ).toBe(200);
  selfUser = await h.signIn("sam_self", "Password123!");

  const betaUser = await h.createUser({
    name: "Bob Beta",
    username: "bob_beta",
    email: "bob_beta@example.com",
    password: "Password123!",
    deptId: deptBId,
  });
  deptBUserId = betaUser.id;

  const noPerm = await h.createUser({
    name: "Nina Chat",
    username: "nina_chat",
    email: "nina_chat@example.com",
    password: "Password123!",
    deptId: deptAId,
  });
  expect(
    (await admin.json(`/api/users/${noPerm.id}`, "PATCH", { roleIds: [chatOnlyRoleId] })).status,
  ).toBe(200);
  noPermUser = await h.signIn("nina_chat", "Password123!");

  // Seed threads, runs, interrupts, AND private canary messages in `agent_messages`.
  const tAlpha = "thread-alpha-1";
  const tSelf = "thread-self-1";
  const tBeta = "thread-beta-1";

  await h.db.insert(schema.agentThreads).values([
    {
      id: tAlpha,
      agentId: "copilot",
      userId: deptAUserId,
      deptId: deptAId,
      title: "Quarterly access review",
    },
    {
      id: tSelf,
      agentId: "copilot",
      userId: selfUserId,
      deptId: deptAId,
      title: "Personal status check",
    },
    {
      id: tBeta,
      agentId: "copilot",
      userId: deptBUserId,
      deptId: deptBId,
      title: "Confidential finance audit",
    },
  ]);

  // Private conversation transcript rows that MUST NEVER leak from /api/agent/runs*
  await h.db.insert(schema.agentMessages).values([
    {
      threadId: tAlpha,
      namespace: "transcript",
      key: tAlpha,
      revision: "rev-1",
      value: [
        { role: "user", content: SECRET_CANARY_USER_MSG },
        { role: "assistant", content: SECRET_CANARY_ASSISTANT_MSG },
      ],
    },
    {
      threadId: tBeta,
      namespace: "transcript",
      key: tBeta,
      revision: "rev-2",
      value: [{ role: "user", content: "BETA_ONLY_SECRET_TEXT" }],
    },
  ]);

  // Timestamps chosen to exercise Asia/Shanghai (+08:00) vs UTC calendar-day boundaries:
  // 2026-06-15T16:30:00.000Z is 2026-06-16 00:30:00+08:00 (June 16 in Shanghai, June 15 in UTC).
  const runAlphaStart = Date.parse("2026-06-15T16:30:00.000Z");
  const runSelfStart = Date.parse("2026-06-15T10:00:00.000Z");
  const runBetaStart = Date.parse("2026-06-16T08:00:00.000Z");

  await h.db.insert(schema.agentRuns).values([
    {
      runId: "run-alpha-1",
      threadId: tAlpha,
      originThreadId: tAlpha,
      threadTitleSnapshot: "Quarterly access review",
      agentSlug: "copilot",
      userId: deptAUserId,
      deptId: deptAId,
      parentRunId: null,
      status: "completed",
      traceId: "trace-alpha-001",
      startedAt: runAlphaStart,
      finishedAt: runAlphaStart + 4_500,
      details: { model: "gpt-test" },
    },
    {
      runId: "run-self-1",
      threadId: tSelf,
      originThreadId: tSelf,
      threadTitleSnapshot: "Personal status check",
      agentSlug: "copilot",
      userId: selfUserId,
      deptId: deptAId,
      parentRunId: null,
      status: "interrupted",
      traceId: "trace-self-002",
      startedAt: runSelfStart,
      finishedAt: null,
      details: {},
    },
    {
      runId: "run-beta-1",
      threadId: tBeta,
      originThreadId: tBeta,
      threadTitleSnapshot: "Confidential finance audit",
      agentSlug: "copilot",
      userId: deptBUserId,
      deptId: deptBId,
      parentRunId: null,
      status: "failed",
      traceId: "trace-beta-003",
      startedAt: runBetaStart,
      finishedAt: runBetaStart + 1_200,
      details: {},
    },
  ]);

  await h.db.insert(schema.agentInterrupts).values([
    {
      interruptId: "int-alpha-2",
      threadId: tAlpha,
      runId: "run-alpha-1",
      status: "resolved",
      requestedAt: runAlphaStart + 2_000,
      resolvedAt: runAlphaStart + 3_500,
      payload: { kind: "tool-approval" },
      kind: "tool-approval",
      toolCallId: "tc-2",
      toolName: "updateUserStatus",
      originalArgs: { username: "bob_beta", banned: true, banReason: "Automated flag" },
      editedArgs: { username: "bob_beta", banned: true, banReason: "Confirmed policy violation" },
      decision: "approved",
      decisionReason: "Verified with security team",
      approverId: deptAUserId,
      decidedAt: new Date(runAlphaStart + 3_400),
    },
    {
      interruptId: "int-alpha-1",
      threadId: tAlpha,
      runId: "run-alpha-1",
      status: "resolved",
      requestedAt: runAlphaStart + 500,
      resolvedAt: runAlphaStart + 1_000,
      payload: { kind: "generic" },
      kind: "generic",
      toolCallId: null,
      toolName: "requestUserStatus",
      originalArgs: null,
      editedArgs: null,
      decision: "resolved",
      decisionReason: null,
      approverId: deptAUserId,
      decidedAt: new Date(runAlphaStart + 900),
    },
    {
      interruptId: "int-self-1",
      threadId: tSelf,
      runId: "run-self-1",
      status: "pending",
      requestedAt: runSelfStart + 600,
      resolvedAt: null,
      payload: { kind: "tool-approval" },
      kind: "tool-approval",
      toolCallId: "tc-self-1",
      toolName: "updateUserStatus",
      originalArgs: { username: "sam_self", banned: false },
      editedArgs: null,
      decision: null,
      decisionReason: null,
      approverId: null,
      decidedAt: null,
    },
  ]);
});

afterAll(async () => h?.dispose());

describe("Agent Runs & HITL Approvals API (/api/agent/runs)", () => {
  it("enforces authentication and agent:run:list permission", async () => {
    expect((await h.app.request("/api/agent/runs")).status).toBe(401);
    expect((await h.app.request("/api/agent/runs/run-alpha-1")).status).toBe(401);
    expect((await noPermUser.request("/api/agent/runs")).status).toBe(403);
    expect((await noPermUser.request("/api/agent/runs/run-alpha-1")).status).toBe(403);
  });

  it("returns paginated runs with filters (status, hasInterrupts, keyword, timezone date range)", async () => {
    const allRes = await admin.request("/api/agent/runs?page=1&pageSize=10");
    expect(allRes.status).toBe(200);
    const allBody = (await allRes.json()) as AgentRunListResponse;
    expect(allBody.total).toBe(3);
    expect(allBody.items.map((item) => item.runId)).toEqual([
      "run-beta-1",
      "run-alpha-1",
      "run-self-1",
    ]);

    const alphaItem = allBody.items.find((item) => item.runId === "run-alpha-1")!;
    expect(alphaItem).toMatchObject({
      threadId: "thread-alpha-1",
      threadTitle: "Quarterly access review",
      agentId: "copilot",
      status: "completed",
      username: "alice_alpha",
      deptName: "Engineering Alpha",
      durationMs: 4_500,
      traceId: "trace-alpha-001",
      interruptCount: 2,
      pendingInterruptCount: 0,
      approvedInterruptCount: 1,
      rejectedInterruptCount: 0,
      cancelledInterruptCount: 0,
    });

    // Status filter
    const interruptedRes = await admin.request("/api/agent/runs?status=interrupted");
    expect(interruptedRes.status).toBe(200);
    const interruptedBody = (await interruptedRes.json()) as AgentRunListResponse;
    expect(interruptedBody.items.map((i) => i.runId)).toEqual(["run-self-1"]);
    expect(interruptedBody.items[0]?.pendingInterruptCount).toBe(1);
    expect(interruptedBody.items[0]?.durationMs).toBeNull();

    // hasInterrupts filter
    const noInterruptsRes = await admin.request("/api/agent/runs?hasInterrupts=false");
    expect(noInterruptsRes.status).toBe(200);
    expect(
      ((await noInterruptsRes.json()) as AgentRunListResponse).items.map((i) => i.runId),
    ).toEqual(["run-beta-1"]);

    const withInterruptsRes = await admin.request("/api/agent/runs?hasInterrupts=true");
    expect(withInterruptsRes.status).toBe(200);
    expect(
      ((await withInterruptsRes.json()) as AgentRunListResponse).items.map((i) => i.runId),
    ).toEqual(["run-alpha-1", "run-self-1"]);

    // Keyword filter (thread title / department / username)
    const keywordRes = await admin.request("/api/agent/runs?keyword=Finance%20Beta");
    expect(keywordRes.status).toBe(200);
    expect(((await keywordRes.json()) as AgentRunListResponse).items.map((i) => i.runId)).toEqual([
      "run-beta-1",
    ]);

    // Timezone-aware calendar date filter (ADR-0009):
    // run-alpha-1 started at 2026-06-15T16:30:00Z = 2026-06-16 00:30+08:00.
    // Querying date 2026-06-16 in Asia/Shanghai includes run-alpha-1 and run-beta-1.
    const shanghaiRes = await admin.request("/api/agent/runs?startAt=2026-06-16&endAt=2026-06-16", {
      headers: { "x-timezone": "Asia/Shanghai" },
    });
    expect(shanghaiRes.status).toBe(200);
    expect(((await shanghaiRes.json()) as AgentRunListResponse).items.map((i) => i.runId)).toEqual([
      "run-beta-1",
      "run-alpha-1",
    ]);

    // Querying date 2026-06-16 in UTC excludes run-alpha-1 (which was June 15 in UTC).
    const utcRes = await admin.request("/api/agent/runs?startAt=2026-06-16&endAt=2026-06-16", {
      headers: { "x-timezone": "UTC" },
    });
    expect(utcRes.status).toBe(200);
    expect(((await utcRes.json()) as AgentRunListResponse).items.map((i) => i.runId)).toEqual([
      "run-beta-1",
    ]);
  });

  it("returns ordered interrupts with original/edited args, approver, and safe Phoenix traceUrl", async () => {
    const res = await admin.request("/api/agent/runs/run-alpha-1");
    expect(res.status).toBe(200);
    const detail = (await res.json()) as AgentRunDetail;

    expect(detail.runId).toBe("run-alpha-1");
    expect(detail.traceId).toBe("trace-alpha-001");
    expect(detail.traceUrl).toBe(`${PHOENIX_BASE_URL}/traces/trace-alpha-001`);
    expect(detail.interrupts.map((i) => i.interruptId)).toEqual(["int-alpha-1", "int-alpha-2"]);

    const approval = detail.interrupts[1]!;
    expect(approval).toMatchObject({
      interruptId: "int-alpha-2",
      kind: "tool-approval",
      toolName: "updateUserStatus",
      status: "resolved",
      decision: "approved",
      decisionReason: "Verified with security team",
      approverId: deptAUserId,
      approverName: "Alice Alpha",
      approverUsername: "alice_alpha",
      originalArgs: { username: "bob_beta", banned: true, banReason: "Automated flag" },
      editedArgs: { username: "bob_beta", banned: true, banReason: "Confirmed policy violation" },
    });
    expect(approval.decidedAt).toBeTruthy();

    // Never leak PHOENIX_API_KEY anywhere in the payload.
    const rawDetail = JSON.stringify(detail);
    expect(rawDetail).not.toContain(PHOENIX_SECRET_KEY);
  });

  it("strictly enforces cross-department and self-only RBAC Data Scope", async () => {
    // Department A manager sees deptA runs (alpha + self) but NEVER deptB (beta)
    const deptListRes = await deptAManager.request("/api/agent/runs");
    expect(deptListRes.status).toBe(200);
    const deptList = (await deptListRes.json()) as AgentRunListResponse;
    expect(deptList.items.map((i) => i.runId)).toEqual(["run-alpha-1", "run-self-1"]);

    expect((await deptAManager.request("/api/agent/runs/run-alpha-1")).status).toBe(200);
    expect((await deptAManager.request("/api/agent/runs/run-beta-1")).status).toBe(404);

    // Self-only user sees ONLY their own run (run-self-1) and gets 404 for sibling in same department
    const selfListRes = await selfUser.request("/api/agent/runs");
    expect(selfListRes.status).toBe(200);
    const selfList = (await selfListRes.json()) as AgentRunListResponse;
    expect(selfList.items.map((i) => i.runId)).toEqual(["run-self-1"]);

    expect((await selfUser.request("/api/agent/runs/run-self-1")).status).toBe(200);
    expect((await selfUser.request("/api/agent/runs/run-alpha-1")).status).toBe(404);
    expect((await selfUser.request("/api/agent/runs/run-beta-1")).status).toBe(404);
  });

  it("never exposes raw agent_messages conversation transcripts in list or detail responses", async () => {
    const listText = await (await admin.request("/api/agent/runs")).text();
    const detailText = await (await admin.request("/api/agent/runs/run-alpha-1")).text();
    const betaDetailText = await (await admin.request("/api/agent/runs/run-beta-1")).text();

    for (const body of [listText, detailText, betaDetailText]) {
      expect(body).not.toContain(SECRET_CANARY_USER_MSG);
      expect(body).not.toContain(SECRET_CANARY_ASSISTANT_MSG);
      expect(body).not.toContain("BETA_ONLY_SECRET_TEXT");
    }

    // Searching by private message canary text also returns zero matches (never queries agent_messages)
    const searchCanaryRes = await admin.request(
      `/api/agent/runs?keyword=${encodeURIComponent(SECRET_CANARY_USER_MSG)}`,
    );
    expect(searchCanaryRes.status).toBe(200);
    expect(((await searchCanaryRes.json()) as AgentRunListResponse).total).toBe(0);
  });
});

it("blocks Impersonation even with agent:run:list", async () => {
  const session = await admin.json(`/api/users/${deptAUserId}/impersonate`, "POST", {});
  expect(session.status).toBe(200);
  const actor = createTestSession(h.app, session.headers.getSetCookie());
  for (const path of ["/api/agent/runs", "/api/agent/runs/run-alpha-1"])
    expect((await actor.request(path)).status).toBe(403);
});

it("keeps the original title, Data Scope and resolved approvals when the owner deletes the thread", async () => {
  const id = "thread-alpha-1";
  await h.db
    .update(schema.agentThreads)
    .set({ title: "Changed", deptId: deptBId })
    .where(eq(schema.agentThreads.id, id));
  expect((await deptAManager.json("/api/agents/copilot/threads/" + id, "DELETE")).status).toBe(200);
  const path = "/api/agent/runs/run-alpha-1";
  expect((await selfUser.request(path)).status).toBe(404);
  expect(await (await deptAManager.request(path)).json()).toMatchObject({
    threadId: id,
    threadTitle: "Quarterly access review",
    userId: deptAUserId,
    deptId: deptAId,
    interruptCount: 2,
  });
  expect(
    await (await deptAManager.request("/api/agent/runs?keyword=Quarterly")).json(),
  ).toMatchObject({ total: 1, items: [{ runId: "run-alpha-1" }] });
  expect(await h.db.$count(schema.agentMessages, eq(schema.agentMessages.threadId, id))).toBe(0);
  expect(
    await h.db
      .select()
      .from(schema.agentInterrupts)
      .where(eq(schema.agentInterrupts.runId, "run-alpha-1")),
  ).toMatchObject([{ threadId: null }, { threadId: null }]);
});
