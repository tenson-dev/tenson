import { randomUUID } from "node:crypto";

import { fakeMemoryModels, fakeText } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { PERMISSIONS } from "@workspace/shared";
import { eq, sql } from "drizzle-orm";
import { expect, vi } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { withTimeout } from "../../../src/lib/async-utils";
import { entities } from "../../../src/modules/attachments/references";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest, records, overlapRequests } from "../../support/attachments";
import {
  createAttachmentParticipantFactory,
  uploadAttachment as upload,
  zipSample,
} from "../../support/file-upload";
import {
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
  type TestSession,
} from "../../support/harness";

const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0 },
  });
  onCleanup(harness.dispose);
  const admin = await harness.signIn("admin", "Admin123!");
  return {
    harness,
    admin,
    adapter,
    participant: createAttachmentParticipantFactory(harness, admin),
  };
});

const chat = "/api/agents/copilot/chat";
const threads = "/api/agents/copilot/threads";
const read = [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_DOWNLOAD];

function submission(threadId: string, attachmentIds: number[], content = "Read these materials") {
  return {
    ...agentTurn(threadId, randomUUID()),
    messages: [{ id: randomUUID(), role: "user", content }],
    forwardedProps: { attachmentIds },
  };
}

async function send(session: TestSession, body: ReturnType<typeof submission>) {
  const response = await session.json(chat, "POST", body);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("RUN_FINISHED");
}

it("combines authorized sources before counting and paging, keeping drafts and private messages out", async ({
  chat: {
    admin,
    adapter,
    participant,
    harness: { db },
  },
}) => {
  const { session } = await participant(
    "candidate_reader",
    [
      ...read,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
    ],
    "ALL",
  );
  const target = randomUUID();
  const history = randomUUID();
  const base = agentAttachmentPath(target);
  const independent = await upload(admin, "first", "report.txt", { bizType: "standalone" });
  const business = await upload(admin, "second", "report.txt");
  expect(
    (
      await admin.json(records, "POST", {
        recordNo: "DOC-1",
        body: [business],
        supplements: [independent],
      })
    ).status,
  ).toBe(201);
  const unsupported = await upload(admin, zipSample, "report.zip", {
    bizType: "standalone",
    mimeType: "application/zip",
  });
  const old = await uploadAgentDraft(session, history, "third", "report.txt");
  const privateThread = randomUUID();
  const privateFile = await uploadAgentDraft(admin, privateThread, "private", "private.txt");
  const draft = await uploadAgentDraft(session, target, "draft", "draft.txt");
  for (const file of [old, privateFile, draft]) expect((await file.confirm()).status).toBe(200);
  adapter.setResponses([{ text: "Saved" }, { text: "Saved privately" }]);
  await send(session, submission(history, [old.fileId]));
  await send(admin, submission(privateThread, [privateFile.fileId]));
  // Historical imports can include the same original in several fields of one record.
  const [businessLink] = await db
    .select()
    .from(schema.sysAttachments)
    .where(eq(schema.sysAttachments.fileId, business));
  await db
    .insert(schema.sysAttachments)
    .values({ ...businessLink!, field: "supplements", sortOrder: 1 });
  await db.update(schema.sysFiles).set({ createdAt: new Date("2026-10-01T00:00:00Z") });
  const get = async (query = "") => {
    const response = await session.request(`${base}/candidates?${query}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    return response.json();
  };
  const page = await get("pageSize=2");
  expect(page).toMatchObject({
    total: 4,
    pageSize: 2,
    page: 1,
    items: [
      {
        id: old.fileId,
        source: "agent_attachment",
        uploaderName: "candidate_reader",
        canSend: true,
      },
      { id: unsupported, source: "standalone", canSend: false, reasonCode: "UNSUPPORTED_FORMAT" },
    ],
  });
  expect(JSON.stringify(page)).not.toMatch(
    /objectKey|Signature|previewUrl|threadId|messageId|recordNo|referenceCount/,
  );
  expect(await get("pageSize=2&page=2")).toMatchObject({
    total: 4,
    items: [
      { id: business, source: "general_attachment", canSend: true },
      { id: independent, source: "standalone", canSend: true },
    ],
  });
  expect(await get("pageSize=2&page=3")).toMatchObject({ total: 4, items: [] });
  expect(await get("keyword=repo&fileType=.txt&source=standalone")).toMatchObject({
    total: 1,
    items: [{ id: independent }],
  });
  expect(await get("keyword=%25")).toMatchObject({ total: 0, items: [] });
  expect((await session.request(`${agentAttachmentPath("legacy")}/candidates`)).status).toBe(400);
  expect((await admin.request(`${agentAttachmentPath(history)}/candidates`)).status).toBe(403);
  expect(await db.$count(schema.agentThreads, eq(schema.agentThreads.id, target))).toBe(0);
});

it("reuses originals without upload authority, keeps order and rechecks each real source after revocation", async ({
  chat: {
    admin,
    adapter,
    participant,
    harness: { db },
  },
}) => {
  const permissions = [...read, PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_LIST];
  const { session, roleId, id } = await participant("source_reader", permissions, "ALL");
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  const standalone = await upload(admin, "STANDALONE", "original.txt", { bizType: "standalone" });
  const business = await upload(admin, "BUSINESS", "company-record.txt");
  expect(
    (
      await admin.json(records, "POST", {
        recordNo: "DOC-2",
        body: [business],
        supplements: [standalone],
      })
    ).status,
  ).toBe(201);
  const originalFiles = await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id);
  const originalLinks = await db
    .select()
    .from(schema.sysAttachments)
    .orderBy(schema.sysAttachments.fileId);
  const preview = () => session.request(`${base}/candidates/${business}/preview-url`);
  const url = await preview();
  expect(url.status).toBe(200);
  const { previewUrl } = (await url.json()) as { previewUrl: string };
  expect(await (await fetch(previewUrl)).text()).toBe("BUSINESS");
  expect(
    (
      await session.json(`${base}/presign-upload`, "POST", {
        fileName: "test.txt",
        sizeBytes: 1,
        mimeType: "text/plain",
      })
    ).status,
  ).toBe(403);
  expect(
    (await admin.json(records, "POST", { recordNo: "DOC-3", body: [business], supplements: [] }))
      .status,
  ).toBe(400);
  const ids = [business, standalone];
  const body = submission(threadId, ids);
  const messageId = body.messages[0]!.id;
  const change = async (permissionCodes: typeof permissions) => {
    expect((await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes })).status).toBe(
      200,
    );
  };
  await change([...read, PERMISSIONS.EXAMPLE_ATTACHMENT_READ]);
  expect(await (await session.request(`${base}/candidates`)).json()).toMatchObject({
    total: 1,
    items: [{ id: business }],
  });
  const denied = await session.json(chat, "POST", body);
  expect(denied.status).toBe(403);
  expect(((await denied.json()) as { invalidAttachments: unknown[] }).invalidAttachments).toEqual([
    { fileId: standalone, code: "UNAVAILABLE" },
  ]);
  expect(await db.$count(schema.agentThreads)).toBe(0);
  await change(permissions);
  const delivered: string[] = [];
  adapter.setResponses(
    [0, 1].map(() => ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      return { text: "Reviewed" };
    }),
  );
  await send(session, body);
  expect(delivered[0]).toContain("BUSINESS");
  expect(delivered[0]).toContain("STANDALONE");
  expect(await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id)).toEqual(
    originalFiles,
  );
  expect(
    await db
      .select()
      .from(schema.sysAttachments)
      .where(eq(schema.sysAttachments.entityType, "attachment_example"))
      .orderBy(schema.sysAttachments.fileId),
  ).toEqual(originalLinks);
  expect(
    await db
      .select()
      .from(schema.sysAttachments)
      .where(eq(schema.sysAttachments.entityType, "agent_message"))
      .orderBy(schema.sysAttachments.sortOrder),
  ).toMatchObject(ids.map((fileId, sortOrder) => ({ fileId, sortOrder, linkedBy: id })));
  const download = () => session.request(`${base}/${business}/download-url?messageId=${messageId}`);
  expect((await download()).status).toBe(200);
  await change([...read, PERMISSIONS.SYSTEM_FILE_LIST]);
  expect((await preview()).status).toBe(403);
  expect((await download()).status).toBe(403);
  const history = await (await session.request(`${chat}?threadId=${threadId}`)).text();
  expect(history).toContain("original.txt");
  expect(history).not.toContain("company-record.txt");
  expect(
    await (await session.json(chat, "POST", agentTurn(threadId, randomUUID()))).text(),
  ).toContain("RUN_FINISHED");
  expect(delivered[1]).not.toContain("BUSINESS");
  expect(await db.$count(schema.sysAttachments)).toBe(4);
  await change(permissions);
  expect((await download()).status).toBe(200);
});

it("releases dependent chat references only when the final business record is detached, even with AI disabled", async ({
  chat: {
    admin,
    adapter,
    harness: { db, redis, fieldCryptoKeyRing, pool },
  },
}) => {
  const threadId = randomUUID();
  const original = await upload(admin, "standalone", "standalone.txt", { bizType: "standalone" });
  const business = await upload(admin, "linked", "dependent.txt");
  const draft = await uploadAgentDraft(admin, threadId, "private", "mine.txt");
  expect((await draft.confirm()).status).toBe(200);
  expect(
    (
      await admin.json(records, "POST", {
        recordNo: "ONE",
        body: [business],
        supplements: [original],
      })
    ).status,
  ).toBe(201);
  const second = await admin.json(records, "POST", { recordNo: "TWO", supplements: [] });
  const { id } = (await second.json()) as { id: number };
  const [link] = await db
    .select()
    .from(schema.sysAttachments)
    .where(eq(schema.sysAttachments.fileId, business));
  await db.insert(schema.sysAttachments).values({ ...link!, entityId: String(id) });
  adapter.setResponses([{ text: "Read" }, { text: "Followed up" }]);
  const body = submission(threadId, [original, draft.fileId, business]);
  await send(admin, body);
  const download = () =>
    admin.request(
      `${agentAttachmentPath(threadId)}/${business}/download-url?messageId=${body.messages[0]!.id}`,
    );
  expect((await admin.json(`${records}/ONE`, "DELETE")).status).toBe(200);
  expect((await download()).status).toBe(200);
  const detail = await (await admin.request(`/api/files/${original}`)).json();
  expect(detail).toMatchObject({
    associationStatus: "linked",
    references: [],
    referenceCount: 0,
    canDelete: false,
  });
  expect((await admin.json(`/api/files/${original}`, "DELETE")).status).toBe(409);
  const offline = createAppWithRuntime({
    pool,
    db,
    redis,
    fieldCryptoKeyRing,
    enableDemoModules: true,
    authSecret: TEST_SECRET,
    appUrl: TEST_BASE_URL,
  });
  try {
    const operator = createTestSession(offline.app);
    expect(
      (await operator.json(`${records}/TWO`, "DELETE", undefined, { cookie: admin.cookie })).status,
    ).toBe(200);
  } finally {
    await offline.close();
  }
  expect((await download()).status).toBe(403);
  const remaining = () =>
    db.select().from(schema.sysAttachments).orderBy(schema.sysAttachments.sortOrder);
  expect(await remaining()).toMatchObject([{ fileId: original }, { fileId: draft.fileId }]);
  expect(
    await (await admin.json(chat, "POST", agentTurn(threadId, randomUUID()))).text(),
  ).toContain("RUN_FINISHED");
  expect(await remaining()).toMatchObject([{ fileId: original }, { fileId: draft.fileId }]);
  expect((await admin.json(`${threads}/${threadId}`, "DELETE")).status).toBe(200);
  expect(await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id)).toMatchObject([
    { id: original, expiresAt: null },
    { id: business, expiresAt: expect.any(Date) },
    { id: draft.fileId, expiresAt: expect.any(Date) },
  ]);
});

for (const first of ["send", "detach"] as const) {
  it(`serializes a chat submission against final business detachment when ${first} wins`, async ({
    chat: { admin, participant, adapter, harness },
  }) => {
    const { session } = await participant(
      "chat_reader",
      [...read, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
      "ALL",
    );
    const fileId = await upload(admin, "shared");
    expect(
      (await admin.json(records, "POST", { recordNo: "RACE", body: [fileId], supplements: [] }))
        .status,
    ).toBe(201);
    const threadId = randomUUID();
    adapter.setResponses([{ text: "Done" }]);
    const post = () => session.json(chat, "POST", submission(threadId, [fileId]));
    const unlink = () => admin.json(`${records}/RACE`, "DELETE");
    const requests = await overlapRequests(
      harness,
      "sys_attachments",
      first === "send" ? post : unlink,
      first === "send" ? unlink : post,
    );
    const [submitted, detached] = first === "send" ? requests : requests.toReversed();
    expect(detached!.status).toBe(200);
    if (first === "send") {
      expect(submitted!.status).toBe(200);
      await submitted!.text();
      expect(await harness.db.$count(schema.agentThreads)).toBe(1);
    } else {
      expect(submitted!.status).toBe(403);
      expect(await submitted!.json()).toMatchObject({
        invalidAttachments: [{ fileId, code: "UNAVAILABLE" }],
      });
      expect(await harness.db.$count(schema.agentThreads)).toBe(0);
    }
    expect(await harness.db.$count(schema.sysAttachments)).toBe(0);
    expect(await harness.db.select().from(schema.sysFiles)).toMatchObject([
      { id: fileId, expiresAt: expect.any(Date) },
    ]);
  });
}

it("checks only the requested files again for selection and keeps a private original until its last thread is removed", async ({
  chat: {
    admin,
    adapter,
    harness: { db },
  },
}) => {
  const first = randomUUID();
  const second = randomUUID();
  const base = agentAttachmentPath(second);
  const file = await uploadAgentDraft(admin, first, "REUSE-ME", "saved.txt");
  const another = await uploadAgentDraft(admin, first, "LEAVE-BEHIND", "private.txt");
  for (const item of [file, another]) expect((await item.confirm()).status).toBe(200);
  const projection: string[] = [];
  adapter.setResponses([
    { text: "First reply" },
    ({ request }) => {
      projection.push(JSON.stringify(request.messages));
      return { text: "Second reply" };
    },
  ]);
  const saved = submission(first, [file.fileId, another.fileId], "Private question");
  await send(admin, saved);
  const check = (attachmentIds: number[]) =>
    admin.json(`${base}/candidates/check`, "POST", { attachmentIds });
  const checked = await check([file.fileId, 999999]);
  expect(checked.status).toBe(200);
  expect(await checked.json()).toEqual([
    expect.objectContaining({ fileId: file.fileId, canSend: true }),
    { fileId: 999999, reasonCode: "UNAVAILABLE" },
  ]);
  expect((await check([file.fileId, file.fileId])).status).toBe(400);
  expect(await db.$count(schema.agentThreads)).toBe(1);
  expect(await db.$count(schema.sysAttachments)).toBe(2);
  const reuse = submission(second, [file.fileId]);
  await send(admin, reuse);
  expect(projection[0]).toContain("REUSE-ME");
  expect(projection[0]).not.toMatch(/LEAVE-BEHIND|private\.txt|Private question|First reply/);
  expect((await admin.json(`${threads}/${first}`, "DELETE")).status).toBe(200);
  const download = (messageId: string) =>
    admin.request(`${base}/${file.fileId}/download-url?messageId=${messageId}`);
  expect((await download(saved.messages[0]!.id)).status).toBe(403);
  expect((await download(reuse.messages[0]!.id)).status).toBe(200);
  expect(await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id)).toMatchObject([
    { id: file.fileId, expiresAt: null },
    { id: another.fileId, expiresAt: expect.any(Date) },
  ]);
  expect((await admin.json(`${threads}/${second}`, "DELETE")).status).toBe(200);
  expect(await db.select().from(schema.sysFiles)).toMatchObject([
    { expiresAt: expect.any(Date) },
    { expiresAt: expect.any(Date) },
  ]);
  expect(await (await check([file.fileId])).json()).toEqual([
    { fileId: file.fileId, reasonCode: "UNAVAILABLE" },
  ]);
});

it("isolates previous uploads between two API Keys and a Session, even when they share a User", async ({
  chat: { admin, adapter, harness },
}) => {
  async function key(name: string) {
    const result = await admin.json("/api/me/api-keys", "POST", {
      name,
      permissions: [...read, PERMISSIONS.SYSTEM_FILE_UPLOAD],
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(result.status).toBe(201);
    const { token } = (await result.json()) as { token: string };
    const headers = { Authorization: "Bearer " + token };
    const client = createTestSession(harness.app);
    return {
      ...client,
      request: (path: string) => client.request(path, { headers }),
      json: (path, method, body) => client.json(path, method, body, headers),
    } satisfies TestSession;
  }
  const clients = [admin, await key("first"), await key("second")];
  const owners = [];
  for (const session of clients) {
    const threadId = randomUUID();
    const file = await uploadAgentDraft(session, threadId, "private", "saved.txt");
    expect((await file.confirm()).status).toBe(200);
    adapter.setResponses([{ text: "Saved" }]);
    await send(session, submission(threadId, [file.fileId]));
    owners.push({ session, threadId, fileId: file.fileId });
  }
  for (const { session, fileId } of owners) {
    const target = randomUUID();
    const base = agentAttachmentPath(target);
    expect(await (await session.request(`${base}/candidates`)).json()).toMatchObject({
      total: 1,
      items: [{ id: fileId }],
    });
    for (const other of owners.filter((owner) => owner.session !== session)) {
      expect(
        (await session.request(`${agentAttachmentPath(other.threadId)}/candidates`)).status,
      ).toBe(403);
      expect((await session.request(`${base}/candidates/${other.fileId}/preview-url`)).status).toBe(
        403,
      );
      const denied = await session.json(chat, "POST", submission(target, [other.fileId]));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        invalidAttachments: [{ fileId: other.fileId, code: "UNAVAILABLE" }],
      });
    }
  }
});

it("uses registered field visibility with the demo module off and never grants access via a chat link", async ({
  rustfs,
  chat: {
    admin,
    adapter,
    harness: { pool, db, redis, fieldCryptoKeyRing, seeded },
  },
}) => {
  const business = await upload(admin, "business", "business.txt");
  expect(
    (await admin.json(records, "POST", { recordNo: "DEMO", body: [business], supplements: [] }))
      .status,
  ).toBe(201);
  const target = randomUUID();
  const base = agentAttachmentPath(target);
  adapter.setResponses([{ text: "Saved" }]);
  await send(admin, submission(target, [business]));
  const production = createAppWithRuntime({
    pool,
    db,
    redis,
    fieldCryptoKeyRing,
    enableDemoModules: false,
    authSecret: TEST_SECRET,
    appUrl: TEST_BASE_URL,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapters: { adapter, memoryModels: fakeMemoryModels, evaluationSampleRate: 0 } },
  });
  const client = createTestSession(production.app);
  const get = async () =>
    (await client.request(`${base}/candidates`, { headers: admin.headers })).json();
  const userId = seeded!.superAdminUserId;
  const contract = {
    fileId: business,
    entityType: "contract",
    field: "body",
    entityId: userId,
    sortOrder: 0,
    linkedBy: userId,
  };
  await db.insert(schema.sysAttachments).values([
    { ...contract, field: "internal" },
    { ...contract, field: "undeclared" },
    { ...contract, entityType: "unknown" },
  ]);
  entities.push({
    entityType: "contract",
    detailPath: "/contract",
    fields: { body: true, internal: true },
    visibleFields: (_actor, field) => eq(field, "body"),
    visibleRecords(tx, actor) {
      return tx
        .select({
          entityId: sql<string>`${schema.sysUsers.id}`.as("visible_record_id"),
          recordNo: sql<string>`'CONTRACT'`.as("visible_record_no"),
        })
        .from(schema.sysUsers)
        .where(eq(schema.sysUsers.id, actor.userId))
        .as("visible_records");
    },
    summary: (recordNo) => ({
      entityName: "Contract",
      recordNo,
      fieldNames: { body: "Main", internal: "Internal" },
    }),
  });
  try {
    expect(await get()).toMatchObject({ total: 0, items: [] });
    await db.insert(schema.sysAttachments).values(contract);
    expect(await get()).toMatchObject({ total: 1, items: [{ id: business }] });
    expect(await (await admin.request(`${base}/candidates`)).json()).toMatchObject({
      total: 1,
      items: [{ id: business }],
    });
  } finally {
    entities.pop();
    await production.close();
  }
});

it("rolls back the whole mixed submission if record access is revoked while the originals are read", async ({
  chat: {
    admin,
    participant,
    harness: { db, objectStorage },
  },
}) => {
  const remaining = [...read, PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_LIST];
  const { session, roleId } = await participant(
    "revoked_reader",
    [...remaining, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    "ALL",
  );
  const threadId = randomUUID();
  const standalone = await upload(admin, "still mine", "shared.txt", { bizType: "standalone" });
  const business = await upload(admin, "record only", "no-longer-readable.txt");
  expect(
    (await admin.json(records, "POST", { recordNo: "ACCESS", body: [business], supplements: [] }))
      .status,
  ).toBe(201);
  const draft = await uploadAgentDraft(session, threadId, "my draft", "mine.txt");
  expect((await draft.confirm()).status).toBe(200);
  const original = await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id);
  const duringRead = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const readObject = objectStorage.readObject;
  const reader = vi.spyOn(objectStorage, "readObject").mockImplementationOnce(async (...args) => {
    duringRead.resolve();
    await resume.promise;
    return readObject(...args);
  });
  const posted = session.json(
    chat,
    "POST",
    submission(threadId, [draft.fileId, business, standalone]),
  );
  try {
    await withTimeout(5000, () => duringRead.promise);
    expect(
      (await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes: remaining })).status,
    ).toBe(200);
  } finally {
    resume.resolve();
    reader.mockRestore();
  }
  const rejected = await posted;
  expect(rejected.status).toBe(403);
  const details = (await rejected.json()) as { invalidAttachments: unknown[] };
  expect(details.invalidAttachments).toEqual([{ fileId: business, code: "UNAVAILABLE" }]);
  expect(JSON.stringify(details)).not.toContain("no-longer-readable");
  expect(await db.$count(schema.agentThreads)).toBe(0);
  expect(await db.$count(schema.agentRuns)).toBe(0);
  expect(await db.$count(schema.agentAttachmentDrafts)).toBe(1);
  expect(await db.select().from(schema.sysFiles).orderBy(schema.sysFiles.id)).toEqual(original);
  expect(await db.select().from(schema.sysAttachments)).toMatchObject([
    { fileId: business, entityType: "attachment_example" },
  ]);
});

it("never signs a candidate if deletion has already locked the same original", async ({
  chat: { admin, harness },
}) => {
  const fileId = await upload(admin, "retired", "retired.txt", { bizType: "standalone" });
  const base = agentAttachmentPath(randomUUID());
  const [removed, preview] = await overlapRequests(
    harness,
    "sys_files",
    () => admin.json(`/api/files/${fileId}`, "DELETE"),
    () => admin.request(`${base}/candidates/${fileId}/preview-url`),
  );
  expect(removed.status).toBe(202);
  expect(preview.status).toBe(403);
  expect(await preview.json()).toMatchObject({ messageKey: "errors.attachmentUnavailable" });
});

it("replays the same file independently per message and never restores a missing link from a snapshot", async ({
  chat: {
    admin,
    adapter,
    harness: { db },
  },
}) => {
  const threadId = randomUUID();
  const fileId = await upload(admin, "original", "original.txt", { bizType: "standalone" });
  const first = submission(threadId, [fileId]);
  const second = submission(threadId, [fileId]);
  const firstId = first.messages[0]!.id;
  const secondId = second.messages[0]!.id;
  adapter.setResponses([{ text: "first" }, { text: "second" }, { text: "follow-up" }]);
  await send(admin, first);
  await send(admin, second);
  // A prior snapshot can outlive a link removed by the source transaction.
  await db
    .delete(schema.sysAttachments)
    .where(eq(schema.sysAttachments.entityId, `${threadId}:${firstId}`));
  const download = (messageId: string) =>
    admin.request(`${agentAttachmentPath(threadId)}/${fileId}/download-url?messageId=${messageId}`);
  expect((await download(firstId)).status).toBe(403);
  expect((await download(secondId)).status).toBe(200);
  expect(
    await (await admin.json(chat, "POST", agentTurn(threadId, randomUUID()))).text(),
  ).toContain("RUN_FINISHED");
  const history = await admin.request(`${chat}?threadId=${threadId}`);
  const { messages } = (await history.json()) as {
    messages: { id: string; metadata?: { attachments: unknown[] } }[];
  };
  expect(messages.find((message) => message.id === firstId)?.metadata?.attachments).toEqual([
    { unavailable: true },
  ]);
  expect(messages.find((message) => message.id === secondId)?.metadata?.attachments).toMatchObject([
    { fileId, filename: "original.txt" },
  ]);
  expect(await db.$count(schema.sysAttachments)).toBe(1);
});

it("reads a whole page of message references with the same database round trips as a single attachment", async ({
  chat: {
    admin,
    adapter,
    harness: { pool },
  },
}) => {
  const threadId = randomUUID();
  const ids: number[] = [];
  for (let index = 0; index < 5; index++) {
    ids.push(
      await upload(admin, `sample ${index}`, `sample-${index}.txt`, { bizType: "standalone" }),
    );
  }
  // Observe the actual transaction clients. A pool-level query hook misses all statements in a transaction.
  interface Client {
    query(statement: string | { text: string }, values?: unknown[]): Promise<unknown>;
  }
  async function historyReads() {
    const clients = new Set<Client>();
    const restore: (() => void)[] = [];
    let reads = 0;
    function acquire(client: Client) {
      if (clients.has(client)) return;
      clients.add(client);
      const query = client.query.bind(client);
      const observer = vi.spyOn(client, "query").mockImplementation((statement, ...args) => {
        const sql = typeof statement === "string" ? statement : statement.text;
        if (sql.includes("sys_attachments")) reads++;
        return query(statement, ...args);
      });
      restore.push(() => observer.mockRestore());
    }
    pool.on("acquire", acquire);
    try {
      const response = await admin.request(`${chat}?threadId=${threadId}`);
      expect(response.status).toBe(200);
      const history = await response.text();
      expect(history).toContain("sample-0.txt");
      return { history, reads };
    } finally {
      pool.off("acquire", acquire);
      for (const release of restore) release();
    }
  }
  adapter.setResponses([{ text: "One" }, { text: "Many" }]);
  await send(admin, submission(threadId, ids.slice(0, 1)));
  const one = await historyReads();
  expect(one.reads).toBeGreaterThan(0);
  await send(admin, submission(threadId, ids));
  const many = await historyReads();
  expect(many.history).toContain("sample-4.txt");
  expect(many.reads).toBe(one.reads);
});

it("filters standalone and record access by Department and denies list-only access at the route", async ({
  chat: {
    admin,
    participant,
    harness: { seeded },
  },
}) => {
  const root = await upload(admin, "same department", "root.txt", { bizType: "standalone" });
  const other = await admin.json("/api/departments", "POST", {
    parentId: seeded!.rootDepartment.id,
    name: "Office",
    code: "office",
    sortOrder: 1,
  });
  expect(other.status).toBe(201);
  const { id } = (await other.json()) as { id: number };
  const branch = await participant(
    "branch_uploader",
    [
      PERMISSIONS.SYSTEM_FILE_UPLOAD,
      PERMISSIONS.SYSTEM_FILE_LIST,
      PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
      PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    ],
    "DEPT",
    id,
  );
  const standalone = await upload(branch.session, "branch", "branch.txt", {
    bizType: "standalone",
  });
  const business = await upload(branch.session, "contract", "contract.txt");
  expect(
    (
      await branch.session.json(records, "POST", {
        recordNo: "BRANCH",
        body: [business],
        supplements: [],
      })
    ).status,
  ).toBe(201);
  const { session, roleId } = await participant(
    "dept_reader",
    [...read, PERMISSIONS.EXAMPLE_ATTACHMENT_READ, PERMISSIONS.SYSTEM_FILE_LIST],
    "DEPT",
  );
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  expect(await (await session.request(`${base}/candidates`)).json()).toMatchObject({
    total: 1,
    items: [{ id: root }],
  });
  const refused = await session.json(
    chat,
    "POST",
    submission(threadId, [standalone, root, business]),
  );
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({
    invalidAttachments: [
      { fileId: standalone, code: "UNAVAILABLE" },
      { fileId: business, code: "UNAVAILABLE" },
    ],
  });
  expect(
    (
      await admin.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_LIST],
      })
    ).status,
  ).toBe(200);
  expect((await session.request(`${base}/candidates`)).status).toBe(403);
  expect((await session.request(`${base}/candidates/${root}/preview-url`)).status).toBe(403);
  expect((await session.json(chat, "POST", submission(threadId, [root]))).status).toBe(403);
});

it("drops only the withdrawn business excerpt between two tool calls in the same follow-up", async ({
  chat: { admin, adapter, participant },
}) => {
  const grants = [...read, PERMISSIONS.SYSTEM_FILE_LIST];
  const permissions = [...grants, PERMISSIONS.EXAMPLE_ATTACHMENT_READ];
  const { session, roleId } = await participant("record_analyst", permissions, "ALL");
  const prefix = "Neutral line\n".repeat(1500);
  const business = await upload(admin, prefix + "CONFIDENTIAL-SHIPMENT", "terms-private.txt");
  const quotes = "item,price\n" + "Neutral,100\n".repeat(1499) + "PUBLIC-QUOTE,140";
  const independent = await upload(admin, quotes, "prices.csv", {
    mimeType: "text/csv",
    bizType: "standalone",
  });
  expect(
    (
      await admin.json(records, "POST", {
        recordNo: "TWO-SOURCES",
        body: [business],
        supplements: [independent],
      })
    ).status,
  ).toBe(201);

  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  expect(await (await session.request(`${base}/candidates?fileType=.csv`)).json()).toMatchObject({
    total: 1,
    items: [{ id: independent, canSend: true, processingMode: "table" }],
  });
  const selection = await session.json(`${base}/candidates/check`, "POST", {
    attachmentIds: [business, independent],
  });
  expect(await selection.json()).toMatchObject([
    { fileId: business, canSend: true, processingMode: "text" },
    { fileId: independent, canSend: true, processingMode: "table" },
  ]);
  adapter.setResponses([{ text: "Materials noted." }]);
  await send(session, submission(threadId, [business, independent]));
  const changeGrants = async (permissionCodes: typeof permissions) => {
    expect((await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes })).status).toBe(
      200,
    );
  };
  const delivered: string[] = [];
  const lookup = (fileId: number) => ({
    toolCalls: [{ name: "readAttachment", input: { fileId, position: 1501 } }],
  });
  adapter.setResponses([
    ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      return lookup(business);
    },
    async ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      // The next model input must forget the previous tool's payload even though
      // the user retains the chat, download and standalone file permissions.
      await changeGrants(grants);
      return lookup(independent);
    },
    ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      return { text: "One source remains." };
    },
  ]);
  async function ask(content: string) {
    const response = await session.json(chat, "POST", {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content }],
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("RUN_FINISHED");
  }
  await ask("Compare both last lines");
  expect(delivered[0]).not.toMatch(/CONFIDENTIAL-SHIPMENT|PUBLIC-QUOTE/);
  expect(delivered[1]).toContain("CONFIDENTIAL-SHIPMENT");
  expect(delivered[2]).toContain("PUBLIC-QUOTE");
  expect(delivered[2]).not.toMatch(/CONFIDENTIAL-SHIPMENT|terms-private/);
  const history = () => session.request(`${chat}?threadId=${threadId}`).then((res) => res.text());
  const restricted = await history();
  expect(restricted).toContain("unavailable");
  expect(restricted).toContain("prices.csv");
  expect(restricted).not.toMatch(/CONFIDENTIAL-SHIPMENT|PUBLIC-QUOTE|terms-private/);
  await changeGrants(permissions);
  expect(await history()).toContain("terms-private.txt");
  adapter.setResponses([
    ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      return { text: "Both sources remain." };
    },
  ]);
  await ask("Which files are available?");
  expect(delivered[3]).toContain("terms-private.txt");
  expect(delivered[3]).not.toMatch(/CONFIDENTIAL-SHIPMENT|PUBLIC-QUOTE/);
});
