import { randomUUID } from "node:crypto";

import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, FILE_STATUSES, PERMISSIONS } from "@tenson/shared";
import { eq, sql } from "drizzle-orm";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { REDIS_KEY_PREFIXES } from "../../../src/lib/redis-namespaces";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest } from "../../support/attachments";
import { createAttachmentParticipantFactory } from "../../support/file-upload";
import { createApiTestHarness, createTestSession, type TestSession } from "../../support/harness";

const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const harness = await createApiTestHarness({
    seed: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0 },
  });
  onCleanup(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  return { harness, user, adapter };
});
const path = "/api/agents/copilot/chat";
const threads = "/api/agents/copilot/threads";
const runs = schema.agentRuns;

function turn(threadId: string, attachmentIds: number[], content = "Review these files") {
  return {
    ...agentTurn(threadId, randomUUID()),
    messages: [{ id: randomUUID(), role: "user", content }],
    forwardedProps: { attachmentIds },
  };
}

it("preserves a live run without its Redis index and recovers an abandoned run before replay and send", async ({
  chat: {
    harness: { db, seeded },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  const runId = randomUUID();
  await db
    .insert(schema.agentThreads)
    .values({ id: threadId, agentId: "copilot", userId: seeded!.superAdminUserId });
  await db.insert(runs).values({ threadId, runId, status: "running", startedAt: Date.now() });
  const read = async () => (await user.request(`${path}?threadId=${threadId}`)).json();
  expect(await read()).toMatchObject({ activeRun: { runId } });
  const blocked = await user.json(path, "POST", agentTurn(threadId, randomUUID()));
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ reasonCode: "THREAD_BUSY" });
  expect(adapter.state.callCount).toBe(0);
  await db
    .update(runs)
    .set({ startedAt: Date.now() - 331_000 })
    .where(eq(runs.runId, runId));
  expect(await read()).toMatchObject({ activeRun: null });
  expect(await db.select().from(runs)).toMatchObject([
    { status: "failed", finishedAt: expect.any(Number) },
  ]);
  const replay = await user.request(`${path}?runId=${runId}&offset=-1`);
  expect(await replay.text()).not.toContain("RUN_STARTED");
  await db
    .insert(runs)
    .values({ threadId, runId: randomUUID(), status: "running", startedAt: Date.now() - 331_000 });
  adapter.setResponses([{ text: "Recovered" }]);
  expect(await (await user.json(path, "POST", agentTurn(threadId, randomUUID()))).text()).toContain(
    "RUN_FINISHED",
  );
  expect(await db.$count(runs, eq(runs.status, "failed"))).toBe(2);
});

it("projects a ready TXT only to the model and replays the original submission once", async ({
  chat: {
    harness: { db },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  const name = "13812348888-report.txt";
  const raw = "DOC-CONTENT 13812348888";
  const draft = await uploadAgentDraft(user, threadId, raw, name);
  const { fileId } = draft;
  expect((await draft.confirm()).status).toBe(200);
  const body = turn(threadId, [fileId], "What is in it? 13812348888");
  const messageId = body.messages[0]!.id;
  let delivered = "";
  adapter.setResponses([
    ({ request }) => {
      delivered = JSON.stringify(request.messages);
      return { text: "Read it" };
    },
  ]);
  const response = await user.json(path, "POST", body);
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain("RUN_FINISHED");
  expect(delivered).toContain("DOC-CONTENT 138****8888");
  expect(delivered).toContain("138****8888-report.txt");
  expect(delivered).not.toMatch(/13812348888|objectKey|attachments":|Signature=/);
  expect(stream).not.toMatch(/DOC-CONTENT|13812348888|Signature=/);
  const expected = {
    fileId,
    filename: name,
    mimeType: "text/plain",
    sizeBytes: Buffer.byteLength(raw),
    kind: "text",
  };
  const [snapshot] = await db
    .select()
    .from(schema.agentMessages)
    .where(eq(schema.agentMessages.threadId, threadId));
  expect(snapshot?.value).toMatchObject([
    { id: messageId, content: "What is in it? 138****8888", metadata: { attachments: [expected] } },
    { role: "assistant" },
  ]);
  expect(JSON.stringify(snapshot?.value)).not.toMatch(/DOC-CONTENT|Signature=|objectKey/);
  expect(await db.$count(schema.sysAttachments)).toBe(1);
  expect(await db.$count(schema.agentAttachmentDrafts)).toBe(0);
  expect(await db.select().from(schema.sysFiles)).toMatchObject([{ id: fileId, expiresAt: null }]);
  const retry = (changes: Record<string, unknown>) =>
    user.json(path, "POST", {
      ...body,
      runId: randomUUID(),
      forwardedProps: { ...body.forwardedProps, ...changes },
    });
  const replay = await retry({
    pageContext: { pageKey: "users", title: "Users", filters: { page: 2 } },
  });
  expect(replay.status).toBe(409);
  expect(await replay.json()).toMatchObject({
    reasonCode: "MESSAGE_ALREADY_COMMITTED",
    messageId,
    runId: body.runId,
  });
  for (const change of [
    { skillName: "another-skill" },
    { modelId: randomUUID() },
    { reasoningEffort: "high" },
    { reasoningEffort: null },
  ]) {
    const changed = await retry(change);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ reasonCode: "MESSAGE_ID_CONFLICT" });
  }
  const conflict = await user.json(path, "POST", {
    ...body,
    runId: randomUUID(),
    messages: [{ ...body.messages[0], content: "What is in it? 13843218888" }],
  });
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ reasonCode: "MESSAGE_ID_CONFLICT" });
  expect(adapter.state.callCount).toBe(1);
  expect(await db.$count(runs)).toBe(1);
  const history = await user.request(`${path}?threadId=${threadId}`);
  expect(history.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await history.json()).toMatchObject({
    messages: [{ id: messageId, metadata: { attachments: [expected] } }, { role: "assistant" }],
    activeRun: null,
  });
  const base = agentAttachmentPath(threadId);
  const preview = () =>
    user.json(`${base}/previews`, "POST", { messageId, attachmentIds: [fileId] });
  const download = () => user.request(`${base}/${fileId}/download-url?messageId=${messageId}`);
  const links = await preview();
  expect(links.status).toBe(200);
  expect(links.headers.get("Cache-Control")).toBe("private, no-store");
  const [link] = (await links.json()) as { fileId: number; previewUrl: string }[];
  expect(link?.fileId).toBe(fileId);
  expect(await (await fetch(link!.previewUrl)).text()).toBe(raw);
  const signed = await download();
  expect(signed.status).toBe(200);
  expect(
    await (await fetch(((await signed.json()) as { downloadUrl: string }).downloadUrl)).text(),
  ).toBe(raw);
  expect(
    (
      await user.json(`${base}/previews`, "POST", {
        messageId: randomUUID(),
        attachmentIds: [fileId],
      })
    ).status,
  ).toBe(403);
  expect((await user.json(`${threads}/${threadId}`, "DELETE")).status).toBe(200);
  expect((await preview()).status).toBe(403);
  expect((await download()).status).toBe(403);
  expect(await db.$count(schema.sysAttachments)).toBe(0);
  expect(await db.select().from(schema.sysFiles)).toMatchObject([
    { id: fileId, expiresAt: expect.any(Date) },
  ]);
});

it("rejects untrusted media, forged metadata and mixed unavailable IDs before creating a thread", async ({
  chat: {
    harness: { db },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  const one = await uploadAgentDraft(user, threadId, "eligible", "eligible.txt");
  const other = await uploadAgentDraft(user, randomUUID(), "foreign", "secret-name.txt");
  const scan = await uploadAgentDraft(user, threadId, "pending", "pending.txt");
  for (const item of [one, other, scan]) expect((await item.confirm()).status).toBe(200);
  const body = turn(threadId, [one.fileId]);
  for (const invalid of [
    { ...body, threadId: "legacy" },
    { ...body, attachmentUrl: "https://example.test/file.txt" },
    { ...body, forwardedProps: { attachmentIds: [one.fileId, one.fileId] } },
    { ...body, forwardedProps: { attachmentIds: [one.fileId, -1] } },
    { ...body, forwardedProps: { attachmentIds: [1, 2, 3, 4, 5, 6] } },
    { ...body, forwardedProps: { attachmentIds: [] } },
    { ...body, forwardedProps: { attachmentIds: [one.fileId], fileUri: "remote" } },
    { ...body, resume: [{ id: "approval", value: true }] },
    ...[
      { id: "legacy" },
      { content: "  " },
      { metadata: { attachments: [{ fileId: one.fileId, filename: "fake.txt" }] } },
      { parts: [{ type: "image", url: "https://example.test/image" }] },
      { content: [{ type: "image", source: { type: "data", value: "base64" } }] },
    ].map((extra) => ({ ...body, messages: [{ ...body.messages[0], ...extra }] })),
  ]) {
    expect((await user.json(path, "POST", invalid)).status).toBe(400);
  }
  await db
    .update(schema.sysFiles)
    .set({ status: FILE_STATUSES.PENDING_SCAN })
    .where(eq(schema.sysFiles.id, scan.fileId));
  const pending = await user.json(path, "POST", turn(threadId, [scan.fileId]));
  expect(pending.status).toBe(409);
  expect(await pending.json()).toMatchObject({
    invalidAttachments: [{ fileId: scan.fileId, code: "SCAN_PENDING" }],
  });
  const denied = await user.json(
    path,
    "POST",
    turn(threadId, [other.fileId, one.fileId, scan.fileId, 99999]),
  );
  expect(denied.status).toBe(403);
  const result = await denied.json();
  expect(result).toMatchObject({
    requestId: expect.any(String),
    messageKey: "errors.forbidden",
    invalidAttachments: [
      { fileId: other.fileId, code: "UNAVAILABLE" },
      { fileId: scan.fileId, code: "SCAN_PENDING" },
      { fileId: 99999, code: "UNAVAILABLE" },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/secret-name|pending.txt|eligible.txt|objectKey/);
  const large = await uploadAgentDraft(user, threadId, "文".repeat(12_000));
  expect((await large.confirm()).status).toBe(200);
  const excessive = await user.json(
    path,
    "POST",
    turn(threadId, [one.fileId, large.fileId], "question".repeat(10_000)),
  );
  expect(excessive.status).toBe(400);
  expect(await excessive.json()).toMatchObject({ reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
  expect(adapter.state.callCount).toBe(0);
  expect(await db.$count(schema.agentThreads)).toBe(0);
  expect(await db.$count(schema.agentAttachmentDrafts)).toBe(4);
  expect(await db.$count(schema.sysAttachments)).toBe(0);
});

it("reserves protected tool results before binding an attachment and lets plain text continue", async ({
  chat: {
    harness: { db, seeded },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  await db.insert(schema.agentThreads).values({
    id: threadId,
    agentId: "copilot",
    userId: seeded!.superAdminUserId,
  });
  const toolCallId = randomUUID();
  const history = [
    { id: randomUUID(), role: "user", content: "Previous action" },
    {
      id: randomUUID(),
      role: "assistant",
      content: null,
      toolCalls: [
        {
          id: toolCallId,
          type: "function",
          function: { name: "updateUserStatus", arguments: "{}" },
        },
      ],
    },
    { id: randomUUID(), role: "tool", toolCallId, content: "approved ".repeat(5900) },
  ];
  await db.insert(schema.agentMessages).values({
    threadId,
    namespace: "transcript",
    key: threadId,
    revision: randomUUID(),
    value: history,
  });
  const draft = await uploadAgentDraft(user, threadId, "x".repeat(11_500));
  expect((await draft.confirm()).status).toBe(200);
  const failed = await user.json(path, "POST", turn(threadId, [draft.fileId]));
  expect(failed.status).toBe(400);
  expect(await failed.json()).toMatchObject({ reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
  expect(adapter.state.callCount).toBe(0);
  expect(await db.$count(schema.agentRuns)).toBe(0);
  expect(await db.$count(schema.agentAttachmentDrafts)).toBe(1);
  expect(await db.$count(schema.sysAttachments)).toBe(0);
  expect(await db.select({ value: schema.agentMessages.value }).from(schema.agentMessages)).toEqual(
    [{ value: history }],
  );
  let summaryInput = "";
  let modelInput = "";
  adapter.setResponses([
    ({ request }) => {
      summaryInput = JSON.stringify(request.messages);
      return { error: "summary unavailable" };
    },
    ({ request }) => {
      modelInput = JSON.stringify(request.messages);
      return { text: "Next" };
    },
  ]);
  expect(await (await user.json(path, "POST", agentTurn(threadId, randomUUID()))).text()).toContain(
    "RUN_FINISHED",
  );
  expect(summaryInput).toContain("Previous action");
  expect(summaryInput).not.toContain(toolCallId);
  expect(summaryInput).not.toContain("approved ");
  expect(modelInput).toContain(toolCallId);
  expect(modelInput).toContain("approved ".repeat(5900));
});

it("rolls back every write if reserving the run, binding references or saving the snapshot fails", async ({
  chat: {
    harness: { db },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  const file = await uploadAgentDraft(user, threadId, "atomic");
  expect((await file.confirm()).status).toBe(200);
  const body = turn(threadId, [file.fileId]);
  await db.execute(sql`CREATE FUNCTION fail_submission() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'simulated write failure'; END; $$`);
  for (const table of [runs, schema.sysAttachments, schema.agentMessages]) {
    await db.execute(sql`CREATE TRIGGER fail_submission BEFORE INSERT ON ${table}
      FOR EACH ROW EXECUTE FUNCTION fail_submission()`);
    try {
      const failure = await user.json(path, "POST", body);
      expect(failure.status).toBe(503);
      expect(await db.$count(schema.agentThreads)).toBe(0);
      expect(await db.$count(runs)).toBe(0);
      expect(await db.$count(schema.sysAttachments)).toBe(0);
      expect(await db.$count(schema.agentMessages)).toBe(0);
      expect(await db.$count(schema.agentAttachmentDrafts)).toBe(1);
      expect(await db.select().from(schema.sysFiles)).toMatchObject([
        { id: file.fileId, expiresAt: expect.any(Date) },
      ]);
      expect(adapter.state.callCount).toBe(0);
    } finally {
      await db.execute(sql`DROP TRIGGER fail_submission ON ${table}`);
    }
  }
  adapter.setResponses([{ text: "Committed" }]);
  expect(await (await user.json(path, "POST", body)).text()).toContain("RUN_FINISHED");
  expect(adapter.state.callCount).toBe(1);
});

it("allows exactly one concurrent producer, rejects changed order and old IDs, and keeps both originals after Stop", async ({
  chat: {
    harness: { db },
    user,
    adapter,
  },
}) => {
  const threadId = randomUUID();
  const first = await uploadAgentDraft(user, threadId, "ONE", "1.txt");
  const second = await uploadAgentDraft(user, threadId, "TWO", "2.txt");
  for (const file of [first, second]) expect((await file.confirm()).status).toBe(200);
  const ids = [second.fileId, first.fileId];
  const body = turn(threadId, ids);
  const started = Promise.withResolvers<AbortSignal>();
  adapter.setResponses([
    async ({ request }) => {
      const signal = request.request!.signal!;
      started.resolve(signal);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "not delivered" };
    },
  ]);
  const firstPost = await user.json(path, "POST", body, { "X-Agent-Delivery": "durable" });
  expect(firstPost.status).toBe(200);
  await firstPost.body?.cancel();
  const signal = await started.promise;
  const repeat = async () => user.json(path, "POST", { ...body, runId: randomUUID() });
  const snapshot = async () => (await user.request(`${path}?threadId=${threadId}`)).json();
  expect(await snapshot()).toMatchObject({
    activeRun: { runId: body.runId },
    messages: [
      { id: body.messages[0]!.id, metadata: { attachments: ids.map((fileId) => ({ fileId })) } },
    ],
  });
  const joined = await user.request(`${path}?runId=${body.runId}&offset=-1`);
  try {
    expect(await (await repeat()).json()).toMatchObject({
      reasonCode: "MESSAGE_ALREADY_COMMITTED",
      runId: body.runId,
    });
    for (const replacement of [
      { attachmentIds: ids.toReversed() },
      { attachmentIds: [first.fileId] },
      {},
    ]) {
      const conflict = await user.json(path, "POST", {
        ...body,
        runId: randomUUID(),
        forwardedProps: replacement,
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ reasonCode: "MESSAGE_ID_CONFLICT" });
    }
    expect(signal.aborted).toBe(false);
  } finally {
    expect(
      (await user.json(path + "?cancel=1", "POST", { threadId, runId: body.runId })).status,
    ).toBe(204);
  }
  expect(await joined.text()).not.toMatch(/not delivered|ONE|TWO/);
  expect(signal.aborted).toBe(true);
  expect(await db.select().from(runs)).toMatchObject([
    { status: "aborted", finishedAt: expect.any(Number) },
  ]);
  expect(
    await db.select().from(schema.sysAttachments).orderBy(schema.sysAttachments.sortOrder),
  ).toMatchObject(ids.map((fileId, sortOrder) => ({ fileId, sortOrder })));
  expect(adapter.state.callCount).toBe(1);
  adapter.setResponses([{ text: "Another answer" }]);
  expect(await (await user.json(path, "POST", agentTurn(threadId, randomUUID()))).text()).toContain(
    "RUN_FINISHED",
  );
  expect(await (await repeat()).json()).toMatchObject({ reasonCode: "MESSAGE_ID_CONFLICT" });
  expect(JSON.stringify(await snapshot())).toContain("2.txt");
  expect(await db.$count(runs)).toBe(2);
});

it("admits a submission only once and leaves drafts intact on a 429 or 402", async ({
  chat: {
    harness: { db },
    adapter,
    user,
  },
}) => {
  const threadId = randomUUID();
  const first = await uploadAgentDraft(user, threadId, "quota A");
  const next = await uploadAgentDraft(user, threadId, "quota B");
  for (const file of [first, next]) expect((await file.confirm()).status).toBe(200);
  const quotaPath = "/api/metering/quotas";
  async function setLimit(metricCode: string, period: string) {
    const created = await user.json(quotaPath, "POST", {
      scopeType: "agent",
      scopeId: "copilot",
      metricCode,
      period,
      limit: 1,
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { id: number }).id;
  }
  const windowId = await setLimit("ai.requests", "minute");
  const initial = turn(threadId, [first.fileId]);
  const body = turn(threadId, [next.fileId]);
  adapter.setResponses([{ text: "accepted once" }]);
  expect(await (await user.json(path, "POST", initial)).text()).toContain("RUN_FINISHED");
  expect(
    await (await user.json(path, "POST", { ...initial, runId: randomUUID() })).json(),
  ).toMatchObject({ reasonCode: "MESSAGE_ALREADY_COMMITTED" });
  const limited = await user.json(path, "POST", body);
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect((await user.json(quotaPath + "/" + windowId, "DELETE")).status).toBe(200);
  await setLimit("ai.tokens", "month");
  adapter.setResponses([{ text: "Consume the available monthly quota." }]);
  expect(await (await user.json(path, "POST", agentTurn(threadId, randomUUID()))).text()).toContain(
    "RUN_FINISHED",
  );
  const exhausted = await user.json(path, "POST", body);
  expect(exhausted.status).toBe(402);
  expect(await exhausted.json()).toMatchObject({ messageKey: "errors.quotaExceeded" });
  expect(adapter.state.callCount).toBe(2);
  expect(await db.$count(runs)).toBe(2);
  expect(await db.select().from(schema.agentAttachmentDrafts)).toMatchObject([
    { fileId: next.fileId },
  ]);
  expect(await db.select().from(schema.sysAttachments)).toMatchObject([{ fileId: first.fileId }]);
});

it("keeps Session and API Key threads isolated in both directions, including after a failed generation", async ({
  chat: { harness, adapter, user },
}) => {
  const bearer = createTestSession(harness.app);
  const issued = await user.json("/api/me/api-keys", "POST", {
    name: "chat key",
    permissions: AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  expect(issued.status).toBe(201);
  const { token } = (await issued.json()) as { token: string };
  const headers = { Authorization: "Bearer " + token };
  const keyed: TestSession = {
    ...bearer,
    json: (path, method, body) => bearer.json(path, method, body, headers),
    request: (path) => bearer.request(path, { headers }),
  };
  for (const [owner, other] of [
    [user, keyed],
    [keyed, user],
  ] as const) {
    const threadId = randomUUID();
    const file = await uploadAgentDraft(owner, threadId, "ACCESS-TEXT", "owner.txt");
    expect((await file.confirm()).status).toBe(200);
    const body = turn(threadId, [file.fileId]);
    const messageId = body.messages[0]!.id;
    const base = agentAttachmentPath(threadId);
    expect((await other.json(path, "POST", body)).status).toBe(403);
    adapter.setResponses([{ error: "Provider unavailable" }]);
    expect(await (await owner.json(path, "POST", body)).text()).toContain("RUN_ERROR");
    expect(await (await owner.request(`${path}?threadId=${threadId}`)).text()).toContain(
      "owner.txt",
    );
    expect((await other.request(`${path}?threadId=${threadId}`)).status).toBe(403);
    expect((await other.request(`${path}?runId=${body.runId}&offset=-1`)).status).toBe(403);
    expect(
      (await other.json(`${base}/previews`, "POST", { messageId, attachmentIds: [file.fileId] }))
        .status,
    ).toBe(403);
    expect(
      (await other.request(`${base}/${file.fileId}/download-url?messageId=${messageId}`)).status,
    ).toBe(403);
    expect((await other.json(`${threads}/${threadId}`, "DELETE")).status).toBe(404);
    expect((await owner.json(`${threads}/${threadId}`, "DELETE")).status).toBe(200);
    const [saved] = await harness.db.select().from(runs).where(eq(runs.runId, body.runId));
    expect(saved).toMatchObject({
      threadId: null,
      originThreadId: threadId,
      authzSnapshot: {
        authChannel: owner === keyed ? "api_key" : "session",
        apiKeyScoped: owner === keyed,
        apiKeyId: saved!.apiKeyId,
      },
    });
    expect(JSON.stringify(saved!.authzSnapshot)).not.toContain(token);
  }
  expect(adapter.state.callCount).toBe(2);
  expect(await harness.db.$count(schema.sysAttachments)).toBe(0);
});

it("retains the accepted message and ends replay when the producer cannot open SSE", async ({
  chat: {
    harness: { db },
    adapter,
    user,
  },
}) => {
  const threadId = randomUUID();
  const draft = await uploadAgentDraft(
    user,
    threadId,
    "Accepted but unavailable to inference",
    "stored.txt",
  );
  expect((await draft.confirm()).status).toBe(200);
  const body = turn(threadId, [draft.fileId]);
  const timer = vi.spyOn(globalThis, "setInterval").mockImplementationOnce(() => {
    throw new Error("cannot open a producer");
  });
  try {
    const failed = await user.json(path, "POST", body);
    expect(failed.status).toBe(503);
  } finally {
    timer.mockRestore();
  }
  expect(await db.select().from(runs)).toMatchObject([
    { runId: body.runId, status: "failed", finishedAt: expect.any(Number) },
  ]);
  const history = await user.request(`${path}?threadId=${threadId}`);
  expect(await history.json()).toMatchObject({
    activeRun: null,
    messages: [
      { id: body.messages[0]!.id, metadata: { attachments: [{ filename: "stored.txt" }] } },
    ],
  });
  expect(await db.$count(schema.sysAttachments)).toBe(1);
  expect(
    await (await user.json(path, "POST", { ...body, runId: randomUUID() })).json(),
  ).toMatchObject({
    reasonCode: "MESSAGE_ALREADY_COMMITTED",
    runId: body.runId,
  });
  const replay = await user.request(`${path}?runId=${body.runId}&offset=-1`, {
    signal: AbortSignal.timeout(3000),
  });
  expect(await replay.text()).not.toContain("RUN_STARTED");
  expect(adapter.state.callCount).toBe(0);
  adapter.setResponses([{ text: "Retry on the next turn" }]);
  expect(await (await user.json(path, "POST", agentTurn(threadId, randomUUID()))).text()).toContain(
    "RUN_FINISHED",
  );
});

it("recovers abandoned producers in the Worker without removing a live run or a terminal interrupt", async ({
  chat: { harness },
}) => {
  const { db, redis, seeded } = harness;
  const stale = randomUUID();
  const live = randomUUID();
  const interrupted = randomUUID();
  await db.insert(schema.agentThreads).values(
    [stale, live].map((id) => ({
      id,
      agentId: "copilot",
      userId: seeded!.superAdminUserId,
    })),
  );
  const expired = Date.now() - 331_000;
  const claimedAt = new Date(expired);
  await db.insert(runs).values([
    {
      threadId: stale,
      runId: stale,
      status: "running",
      startedAt: expired,
      parentRunId: interrupted,
      details: { reserved: true, claimAt: claimedAt },
    },
    { threadId: live, runId: live, status: "running", startedAt: Date.now() },
    { threadId: stale, runId: interrupted, status: "interrupted", startedAt: expired - 1000 },
  ]);
  await db.insert(schema.agentInterrupts).values({
    interruptId: randomUUID(),
    threadId: stale,
    runId: interrupted,
    requestedAt: expired - 1000,
    payload: {},
    decision: "approved",
    decidedAt: claimedAt,
    idempotencyKey: randomUUID(),
    approverId: seeded!.superAdminUserId,
  });
  const key = `${REDIS_KEY_PREFIXES.agent}active:${stale}`;
  await redis.zadd(key, expired, stale);
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
  );
  await expect.poll(() => redis.zcard(key)).toBe(0);
  expect(await db.select().from(runs).where(eq(runs.runId, stale))).toMatchObject([
    { status: "failed", finishedAt: expect.any(Number) },
  ]);
  expect(await db.$count(runs, eq(runs.status, "running"))).toBe(1);
  expect(await db.$count(runs, eq(runs.status, "interrupted"))).toBe(1);
  expect(await db.select().from(schema.agentInterrupts)).toMatchObject([
    { status: "pending", decision: null, decidedAt: null, approverId: null, idempotencyKey: null },
  ]);
});

it("hides a committed original outside the User's new Department and restores it through SELF", async ({
  chat: { harness, user, adapter },
}) => {
  const participant = createAttachmentParticipantFactory(harness, user);
  const author = await participant(
    "read_department",
    [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS],
    "DEPT",
  );
  const threadId = randomUUID();
  const file = await uploadAgentDraft(
    author.session,
    threadId,
    "MATERIAL-IN-ORIGINAL-DEPARTMENT",
    "original.txt",
  );
  expect((await file.confirm()).status).toBe(200);
  const body = turn(threadId, [file.fileId]);
  const messageId = body.messages[0]!.id;
  let nextInput = "";
  adapter.setResponses([{ text: "Read" }]);
  expect(await (await author.session.json(path, "POST", body)).text()).toContain("RUN_FINISHED");
  const dept = await user.json("/api/departments", "POST", {
    parentId: harness.seeded!.rootDepartment.id,
    name: "Branch",
    code: "attachment_branch",
    sortOrder: 1,
  });
  expect(dept.status).toBe(201);
  const patch = (changes: object) => user.json("/api/users/" + author.id, "PATCH", changes);
  expect((await patch({ deptId: ((await dept.json()) as { id: number }).id })).status).toBe(200);
  const history = async () =>
    (await author.session.request(`${path}?threadId=${threadId}`)).json() as Promise<{
      messages: Array<{ metadata?: { attachments?: unknown[] } }>;
    }>;
  const download = () =>
    author.session.request(
      `${agentAttachmentPath(threadId)}/${file.fileId}/download-url?messageId=${messageId}`,
    );
  expect((await history()).messages[0]?.metadata?.attachments).toEqual([{ unavailable: true }]);
  expect((await download()).status).toBe(403);
  adapter.setResponses([
    ({ request }) => {
      nextInput = JSON.stringify(request.messages);
      return { text: "No material" };
    },
  ]);
  expect(
    await (await author.session.json(path, "POST", agentTurn(threadId, randomUUID()))).text(),
  ).toContain("RUN_FINISHED");
  expect(nextInput).not.toMatch(/MATERIAL-IN-ORIGINAL-DEPARTMENT|original.txt|fileId/);
  const self = await user.json("/api/roles", "POST", {
    name: "Own files",
    code: "view_attachment_self",
    permissionCodes: [PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
    dataScope: "SELF",
  });
  expect(self.status).toBe(201);
  const { id } = (await self.json()) as { id: number };
  expect((await patch({ roleIds: [author.roleId, id] })).status).toBe(200);
  expect((await history()).messages[0]?.metadata?.attachments).toMatchObject([
    { fileId: file.fileId, filename: "original.txt" },
  ]);
  expect((await download()).status).toBe(200);
});
