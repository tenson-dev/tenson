import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import {
  DATA_SCOPES,
  extractRichTextPlainText,
  JOB_LOG_STATUSES,
  JOB_TRIGGER_TYPES,
  NOTICE_STATUSES,
  PERMISSIONS,
  plainTextToRichTextDoc,
  SCHEDULED_JOB_STATUSES,
} from "@tenson/shared";
import { eq } from "drizzle-orm";
import { createParser } from "eventsource-parser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { agentTurn as input } from "../support/agent-turn";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../support/harness";

const chatPath = "/api/agents/copilot/chat";
const adapter = fakeText();
let h: ApiTestHarness;
let admin: TestSession;
let seededJobId: number;
let seededJobName: string;
let seededJobHandlerKey: string;
let seededNoticeId: number;
let seededNoticeUpdatedAt: string;

async function pending(session: TestSession, threadId: string) {
  const history = (await (await session.request(`${chatPath}?threadId=${threadId}`)).json()) as {
    interrupts: { pending: { id: string }[] } | null;
  };
  return history.interrupts?.pending.map(({ id }) => id) ?? [];
}

function resume(threadId: string, runId: string, answers: [string, unknown][]) {
  return {
    ...input(threadId, runId),
    resume: answers.map(([interruptId, payload]) => ({
      interruptId,
      status: "resolved",
      payload,
    })),
  };
}

function parseSseEvents(raw: string) {
  const events: Record<string, unknown>[] = [];
  createParser({
    onEvent: ({ data }) => {
      events.push(JSON.parse(data) as Record<string, unknown>);
    },
  }).feed(raw);
  return events;
}

async function createScopedUser(username: string, permissionCodes: string[]) {
  const roleRes = await admin.json("/api/roles", "POST", {
    name: `Role ${username}`,
    code: `role_${username}`,
    dataScope: DATA_SCOPES.ALL,
    permissionCodes,
  });
  expect(roleRes.status).toBe(201);
  const { id: roleId } = (await roleRes.json()) as { id: number };
  const user = await h.createUser({
    name: username,
    username,
    email: `${username}@example.com`,
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect((await admin.json(`/api/users/${user.id}`, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  const session = await h.signIn(username, "Password123!");
  return { roleId, userId: user.id, session };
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

  // Ensure a Scheduled Job and a failed Job Log with sensitive data exist.
  const jobsRes = await admin.request("/api/monitor/jobs?page=1&pageSize=10");
  expect(jobsRes.status).toBe(200);
  const jobsBody = (await jobsRes.json()) as {
    items: { id: number; name: string; handlerKey: string }[];
  };
  seededJobId = jobsBody.items[0]!.id;
  seededJobName = jobsBody.items[0]!.name;
  seededJobHandlerKey = jobsBody.items[0]!.handlerKey;

  await h.db.insert(schema.sysJobLogs).values({
    jobId: seededJobId,
    handlerKey: seededJobHandlerKey,
    triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
    status: JOB_LOG_STATUSES.FAILED,
    durationMs: 1200,
    resultSummary: "Failed contacting 13812348888 apiKey=sk-secretvalue123",
    errorStack: "Error: secret stack trace\n  at internal.ts:42",
    startedAt: new Date(Date.now() - 60_000),
    finishedAt: new Date(Date.now() - 58_800),
  });

  // Seed a draft Notice with sensitive text for redaction verification.
  const noticeRes = await admin.json("/api/notices", "POST", {
    title: "Maintenance Window",
    noticeType: "notice",
    content: plainTextToRichTextDoc("Contact 13812348888 for details."),
  });
  expect(noticeRes.status).toBe(201);
  const notice = (await noticeRes.json()) as { id: number; updatedAt: string };
  seededNoticeId = notice.id;
  seededNoticeUpdatedAt = notice.updatedAt;
});

afterAll(async () => h?.dispose());

it("prunes read and write job/notice tools when the User lacks corresponding Permissions", async () => {
  const { session } = await createScopedUser("chat_only_jn", [PERMISSIONS.AGENT_CHAT]);
  const calls = [
    { name: "listScheduledJobs", input: {} },
    { name: "listFailedJobLogs", input: {} },
    { name: "listNotices", input: {} },
    { name: "getNoticeDetail", input: { id: seededNoticeId } },
    { name: "triggerScheduledJobRun", input: { jobId: seededJobId, jobName: seededJobName } },
    {
      name: "createNoticeDraft",
      input: { title: "Unauthorized", noticeType: "notice", content: "Should not run" },
    },
    {
      name: "updateNoticeDraft",
      input: {
        noticeId: seededNoticeId,
        expectedUpdatedAt: seededNoticeUpdatedAt,
        title: "Unauthorized",
        noticeType: "notice",
        content: "Should not run",
      },
    },
  ];
  adapter.setResponses([{ toolCalls: calls }, { text: "No access" }]);
  const res = await session.json(chatPath, "POST", input("jn-pruned", "jn-pruned-run"));
  expect(res.status).toBe(200);
  const stream = await res.text();
  expect(stream).toContain("RUN_FINISHED");
  expect(stream).not.toContain("tool-approval");
  expect(stream).not.toContain("Maintenance Window");
  expect(stream).not.toContain("secret stack trace");
  expect(await pending(session, "jn-pruned")).toEqual([]);
});

it("queries redacted Scheduled Jobs, failed Job Logs, and Notices with bounded results", async () => {
  let toolResults: unknown;
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: "__lazy__tool__discovery__",
          input: {
            toolNames: ["listScheduledJobs", "listFailedJobLogs", "listNotices", "getNoticeDetail"],
          },
        },
      ],
    },
    {
      toolCalls: [
        { name: "listScheduledJobs", input: { status: SCHEDULED_JOB_STATUSES.ENABLED } },
        { name: "listFailedJobLogs", input: { jobId: seededJobId } },
        { name: "listNotices", input: { keyword: "Maintenance" } },
        { name: "getNoticeDetail", input: { id: seededNoticeId } },
      ],
    },
    ({ request }) => {
      toolResults = request.messages;
      return { text: "Queried" };
    },
  ]);

  const res = await admin.json(chatPath, "POST", input("jn-reads", "jn-reads-run"));
  expect(res.status).toBe(200);
  const stream = await res.text();
  expect(stream).toContain("RUN_FINISHED");

  const serialized = JSON.stringify(toolResults);
  expect(serialized).toContain(seededJobName);
  expect(serialized).toContain("138****8888");
  expect(serialized).toContain("apiKey=[REDACTED]");
  expect(serialized).not.toContain("13812348888");
  expect(serialized).not.toContain("sk-secretvalue123");
  expect(serialized).not.toContain("secret stack trace");
  expect(serialized).toContain("Maintenance Window");
  expect(serialized).toContain(seededNoticeUpdatedAt);
});

it("handles triggerScheduledJobRun pending interrupt, rejection with reason, approval with edited reason, idempotent replay, and audit/run correlation", async () => {
  const { roleId, session } = await createScopedUser("job_runner", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.MONITOR_JOB_LIST,
    PERMISSIONS.MONITOR_JOB_RUN,
  ]);
  const proposed = {
    jobId: seededJobId,
    jobName: seededJobName,
    jobGroup: "system",
    handlerKey: seededJobHandlerKey,
    reason: "Initial retry",
  };

  // 1) Rejection with reason never executes the job.
  const logsBeforeReject = await h.db
    .select()
    .from(schema.sysJobLogs)
    .where(eq(schema.sysJobLogs.jobId, seededJobId));
  adapter.setResponses([
    { toolCalls: [{ name: "triggerScheduledJobRun", input: proposed }] },
    { text: "Rejected" },
  ]);
  const rejectInit = await session.json(
    chatPath,
    "POST",
    input("jn-job-reject", "jn-job-reject-1"),
  );
  expect(await rejectInit.text()).toContain("tool-approval");
  const [rejectApprovalId] = await pending(session, "jn-job-reject");
  expect(rejectApprovalId).toBeTruthy();

  const rejectRes = await session.json(
    chatPath,
    "POST",
    resume("jn-job-reject", "jn-job-reject-2", [
      [rejectApprovalId!, { approved: false, payload: { reason: "Wait for peak hours" } }],
    ]),
    { "Idempotency-Key": "job-reject-once" },
  );
  expect(await rejectRes.text()).toContain("RUN_FINISHED");

  const [rejectedRow] = await h.db
    .select()
    .from(schema.agentInterrupts)
    .where(eq(schema.agentInterrupts.interruptId, rejectApprovalId!));
  expect(rejectedRow).toMatchObject({
    decision: "rejected",
    decisionReason: "Wait for peak hours",
    approverId: expect.any(String),
  });
  const logsAfterReject = await h.db
    .select()
    .from(schema.sysJobLogs)
    .where(eq(schema.sysJobLogs.jobId, seededJobId));
  expect(logsAfterReject).toHaveLength(logsBeforeReject.length);

  // 2) Security checks & approval with edited reason.
  adapter.setResponses([
    { toolCalls: [{ name: "triggerScheduledJobRun", input: proposed }] },
    { text: "Should not run after write" },
  ]);
  const approveInit = await session.json(
    chatPath,
    "POST",
    input("jn-job-approve", "jn-job-approve-1"),
  );
  expect(await approveInit.text()).toContain("tool-approval");
  const [approvalId] = await pending(session, "jn-job-approve");
  expect(approvalId).toBeTruthy();

  // Impersonation blocked.
  const imp = await h.signIn("admin", "Admin123!");
  const userRow = (
    await h.db.select().from(schema.sysUsers).where(eq(schema.sysUsers.username, "job_runner"))
  )[0]!;
  const started = imp.applyResponse(await imp.json(`/api/users/${userRow.id}/impersonate`, "POST"));
  expect(started.status).toBe(200);
  expect(
    (
      await imp.json(
        chatPath,
        "POST",
        resume("jn-job-approve", "jn-job-imp", [[approvalId!, { approved: true, payload: {} }]]),
        { "Idempotency-Key": "job-imp-key" },
      )
    ).status,
  ).toBe(403);

  // Retargeting jobId blocked.
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-job-approve", "jn-job-retarget", [
          [
            approvalId!,
            {
              approved: true,
              payload: {},
              editedArgs: { ...proposed, jobId: seededJobId + 999 },
            },
          ],
        ]),
        { "Idempotency-Key": "job-retarget-key" },
      )
    ).status,
  ).toBe(403);

  // Revoked permission blocked.
  expect(
    (
      await admin.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.MONITOR_JOB_LIST],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-job-approve", "jn-job-revoked", [
          [approvalId!, { approved: true, payload: {} }],
        ]),
        { "Idempotency-Key": "job-revoked-key" },
      )
    ).status,
  ).toBe(403);

  // Restore permission and approve with edited reason.
  expect(
    (
      await admin.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [
          PERMISSIONS.AGENT_CHAT,
          PERMISSIONS.MONITOR_JOB_LIST,
          PERMISSIONS.MONITOR_JOB_RUN,
        ],
      })
    ).status,
  ).toBe(200);

  const edited = { ...proposed, reason: "Approved for immediate retry" };
  const callsBefore = adapter.state.callCount;
  const approveRes = await session.json(
    chatPath,
    "POST",
    resume("jn-job-approve", "jn-job-approve-2", [
      [approvalId!, { approved: true, payload: {}, editedArgs: edited }],
    ]),
    { "Idempotency-Key": "job-approve-once" },
  );
  const approveStream = await approveRes.text();
  expect(approveStream).toContain("RUN_FINISHED");
  // stopAfterWrite prevents a follow-up model call.
  expect(adapter.state.callCount).toBe(callsBefore);

  const events = parseSseEvents(approveStream);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "TOOL_CALL_RESULT",
      metadata: expect.objectContaining({
        interruptId: approvalId,
        jobId: seededJobId,
        jobName: seededJobName,
      }),
    }),
  );

  // Idempotent replay rejected with 409.
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-job-approve", "jn-job-approve-replay", [
          [approvalId!, { approved: true, payload: {}, editedArgs: edited }],
        ]),
        { "Idempotency-Key": "job-approve-once" },
      )
    ).status,
  ).toBe(409);

  // Audit Log correlation via /api/logs/audit.
  await expect
    .poll(async () =>
      h.db
        .select()
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.interruptId, approvalId!)),
    )
    .toHaveLength(1);
  const auditQuery = (await (
    await admin.request(
      `/api/logs/audit?actorType=agent&interruptId=${encodeURIComponent(approvalId!)}`,
    )
  ).json()) as { total: number; items: { action: string; interruptId: string }[] };
  expect(auditQuery).toMatchObject({
    total: 1,
    items: [{ action: "monitor:job:run", interruptId: approvalId }],
  });

  // Agent Run correlation via /api/agent/runs/{runId}.
  const runDetail = (await (
    await admin.request(`/api/agent/runs/${encodeURIComponent("jn-job-approve-1")}`)
  ).json()) as {
    interrupts: { interruptId: string; decision: string; editedArgs: unknown }[];
  };
  expect(runDetail.interrupts).toContainEqual(
    expect.objectContaining({
      interruptId: approvalId,
      decision: "approved",
      editedArgs: edited,
    }),
  );
});

it("handles createNoticeDraft and updateNoticeDraft HITL approvals, keeping notices in draft and blocking published edits", async () => {
  const { roleId, session } = await createScopedUser("notice_editor", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.SYSTEM_NOTICE_LIST,
    PERMISSIONS.SYSTEM_NOTICE_CREATE,
    PERMISSIONS.SYSTEM_NOTICE_UPDATE,
  ]);

  // 1) createNoticeDraft with edited title & content.
  const draftProposal = {
    title: "Draft Title",
    noticeType: "notice" as const,
    content: "Initial draft content.",
  };
  adapter.setResponses([
    { toolCalls: [{ name: "createNoticeDraft", input: draftProposal }] },
    { text: "Should not run after write" },
  ]);
  const createInit = await session.json(chatPath, "POST", input("jn-notice-create", "jn-nc-1"));
  expect(await createInit.text()).toContain("tool-approval");
  const [createApprovalId] = await pending(session, "jn-notice-create");
  expect(createApprovalId).toBeTruthy();

  const editedCreate = {
    title: "Edited Draft Title",
    noticeType: "announcement" as const,
    content: "Updated draft body.",
  };
  const callsBeforeCreate = adapter.state.callCount;
  const createApproveRes = await session.json(
    chatPath,
    "POST",
    resume("jn-notice-create", "jn-nc-2", [
      [createApprovalId!, { approved: true, payload: {}, editedArgs: editedCreate }],
    ]),
    { "Idempotency-Key": "notice-create-once" },
  );
  const createStream = await createApproveRes.text();
  expect(createStream).toContain("RUN_FINISHED");
  expect(adapter.state.callCount).toBe(callsBeforeCreate);

  const [createdNotice] = await h.db
    .select()
    .from(schema.sysNotices)
    .where(eq(schema.sysNotices.title, "Edited Draft Title"));
  expect(createdNotice).toBeDefined();
  expect(createdNotice!.status).toBe(NOTICE_STATUSES.DRAFT);
  expect(createdNotice!.noticeType).toBe("announcement");
  expect(extractRichTextPlainText(createdNotice!.content)).toBe("Updated draft body.");

  // Replay rejected with 409.
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-notice-create", "jn-nc-replay", [
          [createApprovalId!, { approved: true, payload: {}, editedArgs: editedCreate }],
        ]),
        { "Idempotency-Key": "notice-create-once" },
      )
    ).status,
  ).toBe(409);

  // Audit Log correlation.
  await expect
    .poll(async () =>
      h.db
        .select()
        .from(schema.sysAuditLogs)
        .where(eq(schema.sysAuditLogs.interruptId, createApprovalId!)),
    )
    .toMatchObject([{ actorType: "agent", action: "system:notice:create" }]);

  // 2) updateNoticeDraft on the newly created draft Notice.
  const updateProposal = {
    noticeId: createdNotice!.id,
    expectedUpdatedAt: createdNotice!.updatedAt.toISOString(),
    title: "Edited Draft Title",
    noticeType: "announcement" as const,
    content: "Second draft body.",
  };
  adapter.setResponses([
    { toolCalls: [{ name: "updateNoticeDraft", input: updateProposal }] },
    { text: "Should not run" },
  ]);
  const updateInit = await session.json(chatPath, "POST", input("jn-notice-update", "jn-nu-1"));
  expect(await updateInit.text()).toContain("tool-approval");
  const [updateApprovalId] = await pending(session, "jn-notice-update");

  // Retargeting noticeId blocked.
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-notice-update", "jn-nu-retarget", [
          [
            updateApprovalId!,
            {
              approved: true,
              payload: {},
              editedArgs: { ...updateProposal, noticeId: seededNoticeId },
            },
          ],
        ]),
        { "Idempotency-Key": "notice-retarget-key" },
      )
    ).status,
  ).toBe(403);

  // Revoking UPDATE permission blocked.
  expect(
    (
      await admin.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_NOTICE_LIST],
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-notice-update", "jn-nu-revoked", [
          [updateApprovalId!, { approved: true, payload: {} }],
        ]),
        { "Idempotency-Key": "notice-revoked-key" },
      )
    ).status,
  ).toBe(403);

  // Restore permission and approve update.
  expect(
    (
      await admin.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [
          PERMISSIONS.AGENT_CHAT,
          PERMISSIONS.SYSTEM_NOTICE_LIST,
          PERMISSIONS.SYSTEM_NOTICE_UPDATE,
        ],
      })
    ).status,
  ).toBe(200);
  const editedUpdate = { ...updateProposal, title: "Final Draft Title" };
  const updateApproveRes = await session.json(
    chatPath,
    "POST",
    resume("jn-notice-update", "jn-nu-2", [
      [updateApprovalId!, { approved: true, payload: {}, editedArgs: editedUpdate }],
    ]),
    { "Idempotency-Key": "notice-update-once" },
  );
  expect(await updateApproveRes.text()).toContain("RUN_FINISHED");

  const [updatedNotice] = await h.db
    .select()
    .from(schema.sysNotices)
    .where(eq(schema.sysNotices.id, createdNotice!.id));
  expect(updatedNotice!.title).toBe("Final Draft Title");
  expect(updatedNotice!.status).toBe(NOTICE_STATUSES.DRAFT);
  expect(extractRichTextPlainText(updatedNotice!.content)).toBe("Second draft body.");

  // 3) Published Notice cannot be updated via approval.
  const publishRes = await admin.json(
    `/api/notices/${updatedNotice!.id}/publish?expectedUpdatedAt=${encodeURIComponent(updatedNotice!.updatedAt.toISOString())}`,
    "POST",
  );
  expect(publishRes.status).toBe(200);
  const published = (await publishRes.json()) as { id: number; updatedAt: string };

  adapter.setResponses([
    {
      toolCalls: [
        {
          name: "updateNoticeDraft",
          input: {
            noticeId: published.id,
            expectedUpdatedAt: published.updatedAt,
            title: "Should Fail",
            noticeType: "announcement",
            content: "Cannot edit published notice.",
          },
        },
      ],
    },
  ]);
  const pubInit = await session.json(chatPath, "POST", input("jn-notice-pub", "jn-np-1"));
  expect(await pubInit.text()).toContain("tool-approval");
  const [pubApprovalId] = await pending(session, "jn-notice-pub");
  expect(
    (
      await session.json(
        chatPath,
        "POST",
        resume("jn-notice-pub", "jn-np-2", [[pubApprovalId!, { approved: true, payload: {} }]]),
        { "Idempotency-Key": "notice-pub-fail" },
      )
    ).status,
  ).toBe(403);
});

it("withholds Notice and User details when the API Key is revoked during a turn", async () => {
  const keys = "/api/me/api-keys";
  const issued = await admin.json(keys, "POST", {
    name: "Live tool checks",
    permissions: [
      PERMISSIONS.AGENT_CHAT,
      PERMISSIONS.SYSTEM_NOTICE_LIST,
      PERMISSIONS.SYSTEM_USER_UPDATE,
    ],
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  expect(issued.status).toBe(201);
  const key = (await issued.json()) as { id: string; token: string };
  let revoked = false;
  adapter.setResponses([
    {
      toolCalls: [{ name: "__lazy__tool__discovery__", input: { toolNames: ["getNoticeDetail"] } }],
    },
    async () => {
      revoked = (await admin.json(keys + "/" + key.id, "DELETE")).ok;
      return {
        toolCalls: [
          { name: "getNoticeDetail", input: { id: seededNoticeId } },
          { name: "requestUserStatus", input: { name: "admin" } },
        ],
      };
    },
    { text: "Done" },
  ]);
  const response = await createTestSession(h.app).json(
    chatPath,
    "POST",
    input("revoked-key", "revoked-tools"),
    {
      Authorization: "Bearer " + key.token,
    },
  );
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(revoked).toBe(true);
  expect(stream).toContain("requestUserStatus");
  expect(stream).not.toContain("Maintenance Window");
  expect(stream).not.toContain("userStatusScope");
});
