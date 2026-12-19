import { randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";

import { fakeText } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, PERMISSIONS } from "@workspace/shared";
import { storageMaxBytesSetting } from "@workspace/shared/settings";
import { eq } from "drizzle-orm";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { attachmentTest, records } from "../../support/attachments";
import { createAttachmentParticipantFactory, uploadAttachment } from "../../support/file-upload";
import { createApiTestHarness, createTestSession, waitForCondition } from "../../support/harness";

const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0 },
  });
  onCleanup(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const participant = createAttachmentParticipantFactory(harness, user);
  return { harness, user, participant, adapter };
});

const body = { fileName: "private.txt", mimeType: "text/plain", sizeBytes: 4 };
const files = schema.sysFiles;
const drafts = schema.agentAttachmentDrafts;

it("explains duplicate files in the requested Locale before checking attachment status", async ({
  chat: { user },
}) => {
  const path = agentAttachmentPath(randomUUID()) + "/status";
  for (const [locale, message] of [
    ["zh-CN", "同一文件只能添加一次。"],
    ["en-US", "You can attach each file only once."],
    ["ja-JP", "同じファイルは一度だけ添付できます。"],
  ] as const) {
    const response = await user.json(
      path,
      "POST",
      { attachmentIds: [1, 1] },
      { "accept-language": locale },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      message,
      details: [{ path: ["attachmentIds"], message }],
    });
  }
});

it("issues create-only PUTs and exposes a confirmed TXT only within its draft scope", async ({
  chat: { harness, user, adapter },
}) => {
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  const capabilities = await user.request(base + "/capabilities");
  expect(capabilities.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await capabilities.json()).toMatchObject({
    maxFiles: 5,
    maxSizeBytes: 20 * 1024 * 1024,
    formats: expect.arrayContaining([
      {
        mimeType: "text/plain",
        extensions: expect.arrayContaining([".txt", ".log", ".ts"]),
        processingMode: "text",
      },
    ]),
  });
  const draft = await uploadAgentDraft(user, threadId, "test", body.fileName);
  const { fileId } = draft;
  expect(draft.headers).toMatchObject({ "Content-Type": "text/plain", "If-None-Match": "*" });
  const signed = new URL(draft.uploadUrl).searchParams.get("X-Amz-SignedHeaders")!.split(";");
  expect(signed).toEqual(
    expect.arrayContaining(["content-length", "content-type", "if-none-match"]),
  );
  const rewrite = await fetch(draft.uploadUrl, {
    method: "PUT",
    headers: draft.headers,
    body: "next",
  });
  expect(rewrite.ok).toBe(false);
  expect(await (await draft.status()).json()).toMatchObject({
    fileStatus: "pending",
    canSend: false,
  });
  for (const response of [await draft.confirm(), await draft.confirm(), await draft.status()]) {
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      fileId,
      fileStatus: "ready",
      probeStatus: "not_required",
      canSend: true,
      processingMode: "text",
    });
  }
  const [file] = await harness.db.select().from(files).where(eq(files.id, fileId));
  expect(file?.bizType).toBe("agent_attachment");
  expect(file!.expiresAt!.getTime() - file!.createdAt.getTime()).toBeCloseTo(24 * 3600 * 1000, -4);
  expect(await harness.db.select().from(drafts)).toEqual([
    { fileId, agentId: "copilot", threadId, apiKeyId: null },
  ]);
  expect(await harness.db.$count(schema.agentThreads)).toBe(0);
  expect(await harness.db.$count(schema.sysAttachments)).toBe(0);
  expect(adapter.state.callCount).toBe(0);
  expect(
    (await user.json(base + "/presign-upload", "POST", { ...body, bizType: "standalone" })).status,
  ).toBe(400);
  expect(
    (await user.json("/api/files/presign-upload", "POST", { ...body, bizType: "agent_attachment" }))
      .status,
  ).toBe(400);
  expect((await user.json(`/api/files/${fileId}/confirm`, "POST")).status).toBe(404);
  for (const suffix of ["", "/download-url", "/preview-url", "/upload-status"]) {
    expect((await user.request(`/api/files/${fileId}${suffix}`)).status).toBe(404);
  }
  for (const path of ["/api/files", records + "/supplements/candidates"]) {
    expect(await (await user.request(path)).json()).toMatchObject({ total: 0, items: [] });
  }
  expect(
    (await user.json(records, "POST", { recordNo: "REJECT", supplements: [fileId] })).status,
  ).toBe(400);
  const generic = await uploadAttachment(user, "test");
  expect((await user.json(`${base}/${generic}/confirm`, "POST")).status).toBe(403);
  const logs = await harness.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.action, "agent:attachment:presign-upload"));
  expect(logs.length).toBeGreaterThan(0);
  expect(JSON.stringify(logs)).not.toContain(body.fileName);
});

it("requires a new UUID v4 or an owned thread, all Permissions, and the same User and credential", async ({
  chat: { harness, user, participant },
}) => {
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  const reserve = base + "/presign-upload";
  const { id, session: other } = await participant(
    "otherchat",
    [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS],
    "ALL",
  );
  const { session: noDownload } = await participant("nodownload", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.SYSTEM_FILE_UPLOAD,
  ]);
  const { session: noUpload } = await participant("noupload", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  for (const denied of [noDownload, noUpload]) {
    expect((await denied.json(reserve, "POST", body)).status).toBe(403);
  }
  const acting = await harness.signIn("admin", "Admin123!");
  acting.applyResponse(await acting.json(`/api/users/${id}/impersonate`, "POST"));
  expect((await acting.json(reserve, "POST", body)).status).toBe(403);
  for (const bad of ["missing", "00000000-0000-1000-8000-000000000000"]) {
    expect(
      (await user.json(agentAttachmentPath(bad) + "/presign-upload", "POST", body)).status,
    ).toBe(400);
  }
  async function key(name: string) {
    const issued = await user.json("/api/me/api-keys", "POST", {
      name,
      permissions: AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(issued.status).toBe(201);
    const { id, token } = (await issued.json()) as { id: string; token: string };
    return { id, headers: { Authorization: `Bearer ${token}` } };
  }
  const first = await key("chat-first");
  const second = await key("chat-second");
  const bearer = createTestSession(harness.app);
  const draft = await uploadAgentDraft(user, threadId, "test");
  const target = `${base}/${draft.fileId}/confirm`;
  expect((await other.json(target, "POST")).status).toBe(403);
  expect((await bearer.json(target, "POST", undefined, first.headers)).status).toBe(403);
  expect(
    (await user.json(`${agentAttachmentPath(randomUUID())}/${draft.fileId}/confirm`, "POST"))
      .status,
  ).toBe(403);
  const sameOwner = await harness.signIn("admin", "Admin123!");
  expect((await sameOwner.json(target, "POST")).status).toBe(200);
  const fromKey = await bearer.json(reserve, "POST", body, first.headers);
  expect(fromKey.status).toBe(201);
  const { fileId } = (await fromKey.json()) as { fileId: number };
  const status = `${base}/${fileId}/upload-status`;
  expect((await user.request(status)).status).toBe(403);
  expect((await bearer.request(status, { headers: second.headers })).status).toBe(403);
  expect((await bearer.request(status, { headers: first.headers })).status).toBe(200);
  const userId = harness.seeded!.superAdminUserId;
  await harness.db.insert(schema.agentThreads).values([
    { id: threadId, agentId: "copilot", userId, apiKeyId: first.id },
    { id: "existing", agentId: "copilot", userId },
    { id: "another", agentId: "another", userId },
    { id: "other", agentId: "copilot", userId: id },
  ]);
  for (const denied of [threadId, "another", "other"]) {
    const response = await user.json(agentAttachmentPath(denied) + "/presign-upload", "POST", body);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ messageKey: "errors.forbidden" });
  }
  expect((await user.json(target, "POST")).status).toBe(403);
  expect((await bearer.json(reserve, "POST", body, second.headers)).status).toBe(403);
  expect((await bearer.json(reserve, "POST", body, first.headers)).status).toBe(201);
  const existing = agentAttachmentPath("existing") + "/presign-upload";
  expect((await user.json(existing, "POST", body)).status).toBe(201);
  expect((await bearer.json(existing, "POST", body, first.headers)).status).toBe(403);
});

it("checks UTF-8, signatures and active markup even without a scanner, and refuses expired confirmations", async ({
  chat: { user, harness },
}) => {
  const thread = randomUUID();
  for (const content of [
    "%PDF-1.7\n",
    "<!-- doc --><html></html>",
    "<svg/>",
    "a\0b",
    Uint8Array.of(0xff, 0xff, 0x20),
  ]) {
    const draft = await uploadAgentDraft(user, thread, content);
    const rejected = await draft.confirm();
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ messageKey: "errors.uploadedFileTypeMismatch" });
    expect((await draft.confirm()).status).toBe(409);
  }
  const draft = await uploadAgentDraft(user, thread, "a".repeat(65535) + "文");
  expect((await draft.confirm()).status).toBe(200);
  const expired = await uploadAgentDraft(user, thread, "late");
  await harness.db
    .update(files)
    .set({ expiresAt: new Date(0) })
    .where(eq(files.id, expired.fileId));
  expect((await expired.confirm()).status).toBe(404);
  expect((await expired.status()).status).toBe(404);
});

it("retains the deadline through a clean Worker scan and never releases a detected File", async ({
  rustfs,
  onTestFinished,
}) => {
  const harness = await createApiTestHarness({
    seed: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter: fakeText() },
    fileScanner: {
      async scan(stream) {
        return (await text(stream)) === "flagged" ? "infected" : "clean";
      },
    },
  });
  onTestFinished(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const thread = randomUUID();
  const clean = await uploadAgentDraft(user, thread, "safe");
  const flagged = await uploadAgentDraft(user, thread, "flagged");
  for (const draft of [clean, flagged]) {
    expect(await (await draft.confirm()).json()).toMatchObject({
      fileStatus: "pending_scan",
      probeStatus: "not_required",
      canSend: false,
    });
    expect(await (await draft.status()).json()).toMatchObject({
      reasonCode: "SCAN_PENDING",
      canSend: false,
    });
  }
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    { enableExports: false },
  );
  await waitForCondition(async () => (await flagged.status()).status === 409, 10_000);
  expect(await (await flagged.status()).json()).toMatchObject({
    messageKey: "errors.uploadQuarantined",
  });
  expect(await (await clean.status()).json()).toMatchObject({ fileStatus: "ready", canSend: true });
  const [file] = await harness.db.select().from(files).where(eq(files.id, clean.fileId));
  expect(file?.expiresAt).toBeInstanceOf(Date);
});

it("serializes concurrent capacity checks and releases storage only after confirmed removal", async ({
  chat: { user, harness },
}) => {
  const thread = randomUUID();
  const limits = await user.json("/api/settings/limits", "PATCH", {
    [storageMaxBytesSetting.key]: 4,
  });
  expect(limits.status).toBe(200);
  const uploads = await Promise.all(
    ["abcd", "efgh"].map((item) => uploadAgentDraft(user, thread, item)),
  );
  const responses = await Promise.all(uploads.map((draft) => draft.confirm()));
  expect(responses.map(({ status }) => status).sort((a, b) => a - b)).toEqual([200, 400]);
  expect(await responses.find(({ status }) => status === 400)!.json()).toMatchObject({
    messageKey: "errors.storageQuotaExceeded",
  });
  const committed = uploads[responses.findIndex(({ status }) => status === 200)]!;
  const awaiting = uploads[responses.findIndex(({ status }) => status === 400)]!;
  const reserve = agentAttachmentPath(thread) + "/presign-upload";
  expect((await user.json(reserve, "POST", body)).status).toBe(400);
  const [row] = await harness.db.select().from(files).where(eq(files.id, committed.fileId));
  const now = row!.expiresAt!;
  const purge = () => harness.fileStorage.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
  await harness.db
    .update(files)
    .set({ expiresAt: new Date(now.getTime() + 1000) })
    .where(eq(files.id, awaiting.fileId));
  const unavailable = vi
    .spyOn(harness.objectStorage, "deleteObjects")
    .mockRejectedValueOnce(new Error("offline"));
  try {
    expect(await purge()).toMatchObject({ updatedFileCount: 0, failedFileCount: 1 });
    expect((await awaiting.confirm()).status).toBe(400);
    expect((await committed.status()).status).toBe(403);
  } finally {
    unavailable.mockRestore();
  }
  expect(await purge()).toMatchObject({ updatedFileCount: 1, failedFileCount: 0 });
  expect(await harness.objectStorage.headObject(row!.objectKey)).toMatchObject({ exists: false });
  expect(await harness.db.select().from(drafts)).toMatchObject([{ fileId: awaiting.fileId }]);
  expect((await awaiting.confirm()).status).toBe(200);
  expect(await harness.db.$count(schema.usageEvents)).toBe(0);
});

it("keeps cleanup independent of AI and rechecks global references", async ({ harness, admin }) => {
  const threadId = randomUUID();
  expect((await admin.request(agentAttachmentPath(threadId) + "/capabilities")).status).toBe(404);
  const actor = harness.seeded!.superAdminUserId;
  const [unknown, linked] = await harness.db
    .insert(files)
    .values(
      ["missing", "linked"].map((name) => ({
        bizType: "agent_attachment" as const,
        status: "ready" as const,
        originalName: name,
        objectKey: name,
        sizeBytes: 1,
        mimeType: "text/plain",
        createdBy: actor,
        deptId: harness.seeded!.rootDepartment.id,
        expiresAt: new Date(0),
      })),
    )
    .returning();
  await harness.db.insert(drafts).values({ fileId: unknown!.id, threadId, agentId: "copilot" });
  await harness.db.insert(schema.sysAttachments).values({
    fileId: linked!.id,
    entityType: "test",
    entityId: threadId,
    field: "files",
    sortOrder: 0,
    linkedBy: actor,
  });
  expect(
    await harness.fileStorage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) }),
  ).toMatchObject({
    updatedFileCount: 1,
    skippedFileCount: 1,
  });
  expect(await harness.db.$count(drafts)).toBe(0);
  const [remaining] = await harness.db.select().from(files).where(eq(files.id, linked!.id));
  expect(remaining?.status).toBe("ready");
});

it("rechecks the File's original Department after a User moves, including the union with SELF", async ({
  chat: { harness, user, participant },
}) => {
  const permissions = [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS];
  const author = await participant("attachment_author", permissions, "DEPT");
  const threadId = randomUUID();
  const draft = await uploadAgentDraft(author.session, threadId, "before");
  const dept = await user.json("/api/departments", "POST", {
    parentId: harness.seeded!.rootDepartment.id,
    name: "Review",
    code: "review",
    sortOrder: 1,
  });
  expect(dept.status).toBe(201);
  const { id: deptId } = (await dept.json()) as { id: number };
  const patch = (changes: object) => user.json(`/api/users/${author.id}`, "PATCH", changes);
  expect((await patch({ deptId })).status).toBe(200);
  expect((await draft.confirm()).status).toBe(403);
  expect((await draft.status()).status).toBe(403);
  const self = await user.json("/api/roles", "POST", {
    name: "View own",
    code: "chat_self",
    dataScope: "SELF",
    permissionCodes: [PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
  });
  expect(self.status).toBe(201);
  const { id: roleId } = (await self.json()) as { id: number };
  expect((await patch({ roleIds: [author.roleId, roleId] })).status).toBe(200);
  expect((await draft.confirm()).status).toBe(200);
  const [stored] = await harness.db.select().from(files).where(eq(files.id, draft.fileId));
  expect(stored?.deptId).toBe(harness.seeded!.rootDepartment.id);
});

it("does not reserve storage when no private object storage is configured", async ({
  onTestFinished,
}) => {
  const harness = await createApiTestHarness({ seed: true, agent: { adapter: fakeText() } });
  onTestFinished(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const path = agentAttachmentPath(randomUUID());
  expect((await user.request(path + "/capabilities")).status).toBe(503);
  expect((await user.json(path + "/presign-upload", "POST", body)).status).toBe(503);
  expect(await harness.db.$count(drafts)).toBe(0);
  expect(await harness.db.$count(files)).toBe(0);
});
