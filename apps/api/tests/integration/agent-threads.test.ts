import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { executeExpiredAgentHistoryCleanup } from "../../src/modules/agent/chat/cleanup";
import { agentTurn } from "../support/agent-turn";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  type TestSession,
} from "../support/harness";
import { createInMemoryObjectStorageClient } from "../support/in-memory-object-storage";

const threadsPath = "/api/agents/copilot/threads";
const chatPath = "/api/agents/copilot/chat";
const adapter = fakeText();
const storage = createInMemoryObjectStorageClient();
let h: ApiTestHarness;
let admin: TestSession;
let alice: TestSession;
let bob: TestSession;
let aliceId: string;
let bobId: string;

beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    objectStorage: storage,
    agent: {
      adapter,
      sampleRate: 0,
    },
  });
  admin = await h.signIn("admin", "Admin123!");
  const roleRes = await admin.json("/api/roles", "POST", {
    name: "Thread Mgmt Chat Only",
    code: "thread_mgmt_chat_only",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  expect(roleRes.status).toBe(201);
  const { id: roleId } = (await roleRes.json()) as { id: number };

  const aliceUser = await h.createUser({
    name: "Alice",
    username: "alice",
    email: "alice@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  aliceId = aliceUser.id;
  const bobUser = await h.createUser({
    name: "Bob",
    username: "bob",
    email: "bob@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  bobId = bobUser.id;

  expect((await admin.json(`/api/users/${aliceId}`, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  expect((await admin.json(`/api/users/${bobId}`, "PATCH", { roleIds: [roleId] })).status).toBe(
    200,
  );
  alice = await h.signIn("alice", "Password123!");
  bob = await h.signIn("bob", "Password123!");
});

afterAll(async () => h?.dispose());

interface ThreadDto {
  id: string;
  title: string;
  updatedAt: string;
  pinnedAt: string | null;
  archivedAt: string | null;
}

it("filters threads by literal keyword, sorts pinned-first, and supports archive/restore lifecycle", async () => {
  const base = Date.parse("2026-12-01T00:00:00.000Z");
  await h.db.insert(schema.agentThreads).values([
    {
      id: "th-alpha",
      agentId: "copilot",
      userId: aliceId,
      deptId: h.seeded!.rootDepartment.id,
      title: "Alpha summary",
      updatedAt: new Date(base + 1_000),
    },
    {
      id: "th-percent",
      agentId: "copilot",
      userId: aliceId,
      deptId: h.seeded!.rootDepartment.id,
      title: "100% coverage_check \\path",
      updatedAt: new Date(base + 2_000),
    },
    {
      id: "th-gamma",
      agentId: "copilot",
      userId: aliceId,
      deptId: h.seeded!.rootDepartment.id,
      title: "Gamma report",
      updatedAt: new Date(base + 3_000),
    },
    {
      id: "th-bob",
      agentId: "copilot",
      userId: bobId,
      deptId: h.seeded!.rootDepartment.id,
      title: "Bob 100% private",
      updatedAt: new Date(base + 4_000),
    },
  ]);

  // Default active list: unpinned sorted by updatedAt DESC, defaults pinnedAt/archivedAt to null.
  const initialRes = await alice.request(threadsPath);
  expect(initialRes.status).toBe(200);
  const initial = (await initialRes.json()) as ThreadDto[];
  expect(initial.map((t) => t.id)).toEqual(["th-gamma", "th-percent", "th-alpha"]);
  expect(initial[0]).toMatchObject({ pinnedAt: null, archivedAt: null });

  // Literal keyword escaping: %, _, and \ must NOT act as SQL wildcards.
  for (const kw of ["%", "_", "\\", "100%"]) {
    const res = await alice.request(`${threadsPath}?keyword=${encodeURIComponent(kw)}`);
    expect(res.status).toBe(200);
    const items = (await res.json()) as ThreadDto[];
    expect(items.map((t) => t.id)).toEqual(["th-percent"]);
  }

  // Case-insensitive literal match still works.
  const alphaRes = await alice.request(`${threadsPath}?keyword=alpha`);
  expect(((await alphaRes.json()) as ThreadDto[]).map((t) => t.id)).toEqual(["th-alpha"]);

  // Empty PATCH payload is rejected with 400.
  expect((await alice.json(`${threadsPath}/th-alpha`, "PATCH", {})).status).toBe(400);

  // Pin th-alpha, then th-percent later so th-percent has a newer pinnedAt.
  const pinAlphaRes = await alice.json(`${threadsPath}/th-alpha`, "PATCH", { pinned: true });
  expect(pinAlphaRes.status).toBe(200);
  const pinAlpha = (await pinAlphaRes.json()) as ThreadDto;
  expect(pinAlpha.pinnedAt).not.toBeNull();
  expect(pinAlpha.archivedAt).toBeNull();

  // Ensure deterministic strictly later pinnedAt for th-percent.
  await h.db
    .update(schema.agentThreads)
    .set({ pinnedAt: new Date(Date.parse(pinAlpha.pinnedAt!) + 5_000) })
    .where(eq(schema.agentThreads.id, "th-percent"));

  const pinnedOrder = (await (await alice.request(threadsPath)).json()) as ThreadDto[];
  expect(pinnedOrder.map((t) => t.id)).toEqual(["th-percent", "th-alpha", "th-gamma"]);

  // Idempotent re-pin preserves pinnedAt timestamp.
  const repinRes = await alice.json(`${threadsPath}/th-alpha`, "PATCH", { pinned: true });
  expect(((await repinRes.json()) as ThreadDto).pinnedAt).toBe(pinAlpha.pinnedAt);

  // Unpin th-percent -> th-alpha stays pinned first, then gamma, then percent.
  const unpinRes = await alice.json(`${threadsPath}/th-percent`, "PATCH", { pinned: false });
  expect(((await unpinRes.json()) as ThreadDto).pinnedAt).toBeNull();
  const afterUnpin = (await (await alice.request(threadsPath)).json()) as ThreadDto[];
  expect(afterUnpin.map((t) => t.id)).toEqual(["th-alpha", "th-gamma", "th-percent"]);

  // Cross-user isolation on PATCH.
  expect((await bob.json(`${threadsPath}/th-alpha`, "PATCH", { pinned: false })).status).toBe(404);
  expect((await bob.json(`${threadsPath}/th-alpha`, "PATCH", { archived: true })).status).toBe(404);

  // Archive th-gamma -> hidden from default active list, visible in archived and all.
  const archiveRes = await alice.json(`${threadsPath}/th-gamma`, "PATCH", { archived: true });
  expect(archiveRes.status).toBe(200);
  const archivedDto = (await archiveRes.json()) as ThreadDto;
  expect(archivedDto.archivedAt).not.toBeNull();

  expect(
    ((await (await alice.request(threadsPath)).json()) as ThreadDto[]).map((t) => t.id),
  ).toEqual(["th-alpha", "th-percent"]);
  expect(
    ((await (await alice.request(`${threadsPath}?archived=active`)).json()) as ThreadDto[]).map(
      (t) => t.id,
    ),
  ).toEqual(["th-alpha", "th-percent"]);
  expect(
    ((await (await alice.request(`${threadsPath}?archived=archived`)).json()) as ThreadDto[]).map(
      (t) => t.id,
    ),
  ).toEqual(["th-gamma"]);
  expect(
    ((await (await alice.request(`${threadsPath}?archived=all`)).json()) as ThreadDto[]).map(
      (t) => t.id,
    ),
  ).toEqual(["th-alpha", "th-gamma", "th-percent"]);

  // Restore th-gamma -> back in active list.
  const restoreRes = await alice.json(`${threadsPath}/th-gamma`, "PATCH", { archived: false });
  expect(restoreRes.status).toBe(200);
  expect(((await restoreRes.json()) as ThreadDto).archivedAt).toBeNull();
  expect(
    ((await (await alice.request(threadsPath)).json()) as ThreadDto[]).map((t) => t.id),
  ).toEqual(["th-alpha", "th-gamma", "th-percent"]);

  // Impersonation blocks PATCH on threads.
  const impRes = await admin.json(`/api/users/${aliceId}/impersonate`, "POST", {});
  expect(impRes.status).toBe(200);
  const impersonated = createTestSession(h.app, impRes.headers.getSetCookie());
  expect(
    (await impersonated.json(`${threadsPath}/th-alpha`, "PATCH", { pinned: false })).status,
  ).toBe(403);
});

it("exports redacted Markdown with Time Zone formatting, source summaries, isolation, and Impersonation block", async () => {
  adapter.setResponses([
    {
      thinking: "SUPER_SECRET_INTERNAL_THINKING",
      text: "Here is the summary for 13812348888 and key sk-exportsecret123456 Bearer rawtokenvalue.",
    },
  ]);

  const turn = agentTurn("th-export", "run-export-1");
  turn.messages[0]!.content = "Check report for 13900001111";
  const chatRes = await alice.json(chatPath, "POST", turn);
  expect(chatRes.status).toBe(200);
  expect(await chatRes.text()).toContain("RUN_FINISHED");

  // Inject an extra system message, revoked attachment metadata, and a safe export/source summary
  // into the transcript snapshot to verify redaction and exclusion guarantees strictly.
  const [snap] = await h.db
    .select()
    .from(schema.agentMessages)
    .where(eq(schema.agentMessages.threadId, "th-export"));
  expect(snap).toBeDefined();
  const messages = snap!.value as Array<Record<string, unknown>>;
  messages.unshift({
    id: "sys-1",
    role: "system",
    content: "INTERNAL_SYSTEM_PROMPT_DO_NOT_LEAK",
  });
  messages.push({
    id: "u-revoked",
    role: "user",
    content: "Please check attached file",
    metadata: {
      attachments: [
        {
          fileId: 999999,
          filename: "revoked-secret-file.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          kind: "pdf",
        },
      ],
    },
  });
  messages.push({
    id: "a-source",
    role: "assistant",
    content: [{ type: "text", content: "Export ready with sk-nestedsecret999." }],
    thinking: "ANOTHER_PRIVATE_THOUGHT",
    metadata: {
      tanstack: { run: { id: "run-export-1", traceId: "trace-internal-xyz" } },
    },
    toolCalls: [
      {
        id: "tc-load-skill",
        type: "function",
        function: { name: "loadSkill", arguments: '{"name":"internal-skill"}' },
      },
      {
        id: "tc-export",
        type: "function",
        function: { name: "exportBannedUsers", arguments: '{"deptId":1}' },
      },
      {
        id: "tc-doc",
        type: "function",
        function: { name: "readAttachment", arguments: '{"query":"top-secret-query"}' },
      },
    ],
  });
  // Persist real @tanstack/ai role: "tool" messages where setResultMetadata lives on message.metadata.
  messages.push(
    {
      id: "tool-export",
      role: "tool",
      toolCallId: "tc-export",
      content: JSON.stringify({ secretRawToolPayload: "RAW_TOOL_OUTPUT_MUST_NOT_LEAK" }),
      metadata: {
        jobId: 42,
        fileName: "banned-users-13812348888.xlsx",
        totalRows: 5,
        tanstack: { run: { id: "run-export-1" } },
      },
    },
    {
      id: "tool-doc",
      role: "tool",
      toolCallId: "tc-doc",
      content: "RAW_ATTACHMENT_EXCERPT_MUST_NOT_LEAK",
      metadata: {
        status: "read",
        unit: "page",
        fileIndex: 1,
        positions: [2, 3],
        complete: true,
        tanstack: { run: { id: "run-export-1" } },
      },
    },
  );
  await h.db
    .update(schema.agentMessages)
    .set({ value: messages })
    .where(eq(schema.agentMessages.id, snap!.id));

  await h.db
    .update(schema.agentThreads)
    .set({
      title: "Export / Demo * Audit 13812348888",
      updatedAt: new Date("2026-12-18T18:30:00.000Z"),
    })
    .where(eq(schema.agentThreads.id, "th-export"));

  // Cross-user and missing thread checks.
  expect((await bob.request(`${threadsPath}/th-export/export`)).status).toBe(404);
  expect((await alice.request(`${threadsPath}/does-not-exist/export`)).status).toBe(404);

  // Export in UTC.
  const utcRes = await alice.request(`${threadsPath}/th-export/export`, {
    headers: { "Accept-Language": "en-US", "X-Timezone": "UTC" },
  });
  expect(utcRes.status).toBe(200);
  expect(utcRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(utcRes.headers.get("cache-control")).toBe("private, no-store");
  expect(utcRes.headers.get("x-content-type-options")).toBe("nosniff");
  const disposition = utcRes.headers.get("content-disposition") ?? "";
  expect(disposition).toContain("attachment");
  expect(disposition).toContain(".md");
  expect(disposition).not.toContain("13812348888");
  expect(disposition).not.toContain("/");

  const utcMd = await utcRes.text();
  expect(utcMd).toContain("138****8888");
  expect(utcMd).toContain("139****1111");
  expect(utcMd).toContain("[REDACTED]");
  expect(utcMd).toContain("banned-users-138****8888.xlsx");
  expect(utcMd).toContain("5");
  expect(utcMd).toContain("2, 3");
  expect(utcMd).toContain("UTC");

  // Strict exclusions.
  expect(utcMd).not.toMatch(
    /13812348888|13900001111|sk-exportsecret123456|rawtokenvalue|sk-nestedsecret999/,
  );
  expect(utcMd).not.toContain("INTERNAL_SYSTEM_PROMPT_DO_NOT_LEAK");
  expect(utcMd).not.toContain("SUPER_SECRET_INTERNAL_THINKING");
  expect(utcMd).not.toContain("ANOTHER_PRIVATE_THOUGHT");
  expect(utcMd).not.toContain("trace-internal-xyz");
  expect(utcMd).not.toContain("internal-skill");
  expect(utcMd).not.toContain("top-secret-query");
  expect(utcMd).not.toContain("revoked-secret-file.pdf");
  expect(utcMd).not.toContain("RAW_TOOL_OUTPUT_MUST_NOT_LEAK");
  expect(utcMd).not.toContain("RAW_ATTACHMENT_EXCERPT_MUST_NOT_LEAK");

  // Export in Asia/Tokyo (+9 -> 2026-12-19 03:30 instead of 2026-12-18 18:30 UTC).
  const tokyoRes = await alice.request(`${threadsPath}/th-export/export`, {
    headers: { "Accept-Language": "ja-JP", "X-Timezone": "Asia/Tokyo" },
  });
  expect(tokyoRes.status).toBe(200);
  const tokyoMd = await tokyoRes.text();
  expect(tokyoMd).toContain("Asia/Tokyo");
  expect(tokyoMd).toContain("2026/12/19");
  expect(tokyoMd).toContain("3:30");

  // Impersonation blocks export.
  const impRes = await admin.json(`/api/users/${aliceId}/impersonate`, "POST", {});
  expect(impRes.status).toBe(200);
  const impersonated = createTestSession(h.app, impRes.headers.getSetCookie());
  expect((await impersonated.request(`${threadsPath}/th-export/export`)).status).toBe(403);
});

it.each(["manual", "archived"])(
  "separates %s conversation deletion from Run Evidence retention",
  async (mode) => {
    const {
      agentThreads: threads,
      agentRuns: runs,
      agentInterrupts: interrupts,
      agentMessages: messages,
      agentRunToolCalls: calls,
      agentRunRetrievals: hits,
    } = schema;
    const id = "retention-" + mode;
    const key = "agent/results/" + id;
    const owner = { userId: aliceId, deptId: h.seeded!.rootDepartment.id };
    const now = Date.now();
    await h.db
      .insert(threads)
      .values({ ...owner, id, agentId: "copilot", archivedAt: new Date(0) });
    await storage.putObject({ key, body: "private", contentType: "application/json" });
    await h.db.insert(messages).values({
      threadId: id,
      namespace: "transcript",
      key: id,
      revision: "1",
      blobs: { "0": key },
      value: [],
    });
    await h.db.insert(runs).values({
      ...owner,
      originThreadId: id,
      threadId: id,
      runId: id,
      agentSlug: "copilot",
      threadTitleSnapshot: "Title",
      status: "running",
      startedAt: now - 1000,
    });
    const cleanup = () =>
      executeExpiredAgentHistoryCleanup({
        db: h.db,
        settings: h.settings,
        objectStorage: storage,
        locale: "en-US",
        signal: new AbortController().signal,
        payload: { dryRun: false, runsRetentionDays: 30, archivedThreadsRetentionDays: 1 },
      });
    const remove = async (expectedStatus: number) => {
      const response = await alice.json(threadsPath + "/" + id, "DELETE");
      expect(response.status).toBe(expectedStatus);
    };
    for (const status of ["running", "interrupted"]) {
      await h.db.update(runs).set({ status }).where(eq(runs.runId, id));
      await remove(409);
      await cleanup();
      expect(storage.objects.has(key)).toBe(true);
      expect(await h.db.$count(threads, eq(threads.id, id))).toBe(1);
    }
    await h.db.update(runs).set({ status: "completed", finishedAt: now }).where(eq(runs.runId, id));
    await h.db.insert(interrupts).values({
      threadId: id,
      runId: id,
      interruptId: id,
      status: "resolved",
      requestedAt: now,
      resolvedAt: now,
      payload: {},
    });
    const identity = {
      runId: id,
      sequence: 1,
      toolCallId: id,
      agentSlug: "copilot",
      definitionVersionNumber: 1,
    };
    await h.db.insert(calls).values({
      ...identity,
      toolName: "lookup",
      kind: "builtin",
      durationMs: 1,
      status: "completed",
      interruptId: id,
    });
    await h.db.insert(hits).values({
      ...identity,
      knowledgeBaseId: 1,
      knowledgeBaseName: "Source",
      documentId: 1,
      documentName: "Doc",
      headingPath: [],
      ordinal: 1,
      location: { unit: "page", start: 1, end: 1 },
      hybridScore: 0.7,
      rerankStatus: "disabled",
      excerpt: "excerpt",
    });
    if (mode === "manual") await remove(200);
    else await cleanup();
    expect(storage.objects.has(key)).toBe(false);
    expect(await h.db.$count(messages, eq(messages.threadId, id))).toBe(0);
    expect(await h.db.$count(threads, eq(threads.id, id))).toBe(0);
    expect(await h.db.select().from(runs).where(eq(runs.runId, id))).toMatchObject([
      { threadId: null, originThreadId: id },
    ]);
    const counts = () =>
      Promise.all([
        h.db.$count(runs, eq(runs.runId, id)),
        h.db.$count(interrupts, eq(interrupts.runId, id)),
        h.db.$count(calls, eq(calls.runId, id)),
        h.db.$count(hits, eq(hits.runId, id)),
      ]);
    expect(await counts()).toEqual([1, 1, 1, 1]);
    await h.db.update(runs).set({ startedAt: 0, finishedAt: 1 }).where(eq(runs.runId, id));
    await cleanup();
    expect(await counts()).toEqual([0, 0, 0, 0]);
  },
);

it("records cache hits under the published version and executing Authorization Snapshot", async () => {
  const id = "cached-read";
  const lookup = { name: "getDepartmentTree", input: {} };
  adapter.setResponses([
    { toolCalls: [{ name: "__lazy__tool__discovery__", input: { toolNames: [lookup.name] } }] },
    { toolCalls: [{ id: "first", ...lookup }] },
    { toolCalls: [{ id: "second", ...lookup }] },
    { text: "done" },
  ]);
  expect(await (await admin.json(chatPath, "POST", agentTurn(id, id))).text()).toContain(
    "RUN_FINISHED",
  );
  const detail = await (await admin.request("/api/agent/runs/" + id)).json();
  expect(detail).toMatchObject({
    definitionVersionNumber: 1,
    definitionVersionId: expect.any(Number),
    definitionId: expect.any(Number),
    authzSnapshot: {
      userId: h.seeded!.superAdminUserId,
      authChannel: "session",
      isSuperAdmin: true,
      permissionCount: expect.any(Number),
    },
    toolCalls: expect.arrayContaining([
      expect.objectContaining({
        toolCallId: "first",
        kind: "builtin",
        riskLevel: "read",
        fromCache: false,
      }),
      expect.objectContaining({ toolCallId: "second", fromCache: true }),
    ]),
  });
});
