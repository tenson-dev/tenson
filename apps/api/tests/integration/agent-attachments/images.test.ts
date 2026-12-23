import { randomUUID } from "node:crypto";

import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, PERMISSIONS } from "@tenson/shared";
import { allowSessionModelOverrideSetting, storageMaxBytesSetting } from "@tenson/shared/settings";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { startWorkerProcess } from "../../../src/lib/process-host";
import { agentAdapter, createAgentModelSource } from "../../../src/modules/agent/models/runtime";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest, records } from "../../support/attachments";
import { createAttachmentParticipantFactory, uploadAttachment } from "../../support/file-upload";
import {
  createApiTestHarness,
  waitForCondition,
  TEST_FIELD_ENCRYPTION_KEY,
  TEST_BASE_URL,
  TEST_SECRET,
} from "../../support/harness";

const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const attachmentInputs: { image: "data" | "url" } = { image: "data" };
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0, attachmentInputs },
  });
  onCleanup(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  async function startWorkers() {
    await harness.startWorkers(
      parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
      { enableExports: false, enableImports: false },
    );
  }
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  function turn(attachmentIds: number[]) {
    return {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content: "What does this show?" }],
      forwardedProps: { attachmentIds },
    };
  }
  const send = (attachmentIds: number[]) =>
    user.json("/api/agents/copilot/chat", "POST", turn(attachmentIds));
  return { harness, user, adapter, attachmentInputs, startWorkers, threadId, base, turn, send };
});

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAMCAIAAADUCbv3AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFElEQVQYlWP4z8CABzGMSjNQPVgAVuV3iX/EAgUAAAAASUVORK5CYII=",
  "base64",
);

it("withholds a released image until the Worker has decoded the original, even without a scanner", async ({
  chat: { user, adapter, threadId, send, startWorkers },
}) => {
  const draft = await uploadAgentDraft(user, threadId, png, "capture.png", "image/png");
  const pending = await draft.confirm();
  expect(pending.status).toBe(200);
  expect(await pending.json()).toMatchObject({
    fileStatus: "ready",
    probeStatus: "pending",
    canSend: false,
    reasonCode: "PROBE_PENDING",
  });
  const rejected = await send([draft.fileId]);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({
    invalidAttachments: [{ fileId: draft.fileId, code: "PROBE_PENDING" }],
  });
  expect(adapter.state.callCount).toBe(0);
  await startWorkers();
  await waitForCondition(
    async () =>
      ((await (await draft.status()).json()) as { probeStatus: string }).probeStatus === "passed",
    10_000,
  );
  expect(await (await draft.status()).json()).toMatchObject({
    probeStatus: "passed",
    canSend: true,
    processingMode: "image",
    facts: { width: 10, height: 12, frames: 1 },
  });
});
it("only inspects selected originals, shares one check, and retries an I/O failure without replacing the File", async ({
  chat: { harness, user, startWorkers, base },
}) => {
  const id = await uploadAttachment(user, png, "standalone.png", {
    mimeType: "image/png",
    bizType: "standalone",
  });
  const list = async () => (await user.request(base + "/candidates")).json();
  const ids = { attachmentIds: [id] };
  const check = () => user.json(base + "/candidates/check", "POST", ids);
  const status = async () =>
    (await user.json(base + "/status", "POST", ids)).json() as Promise<{ probeStatus: string }[]>;
  expect(await list()).toMatchObject({
    items: [{ fileId: id, probeStatus: "missing", canSend: false }],
  });
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
  for (const res of await Promise.all([check(), check()])) {
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject([
      { fileId: id, probeStatus: "pending", canSend: false },
    ]);
  }
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(1);
  const outage = vi
    .spyOn(harness.objectStorage, "readObject")
    .mockRejectedValueOnce(new Error("storage offline"));
  try {
    await startWorkers();
    await waitForCondition(async () => (await status())[0]?.probeStatus === "failed", 10_000);
    expect(await status()).toMatchObject([{ reasonCode: "PROBE_FAILED", canSend: false }]);
  } finally {
    outage.mockRestore();
  }
  expect((await check()).status).toBe(202);
  await waitForCondition(async () => (await status())[0]?.probeStatus === "passed", 10_000);
  expect(await list()).toMatchObject({
    items: [{ fileId: id, canSend: true, facts: { width: 10, height: 12 } }],
  });
  expect((await check()).status).toBe(200);
  expect(await harness.db.$count(schema.sysFiles)).toBe(1);
  expect(await harness.db.$count(schema.sysAttachments)).toBe(0);
});
it("waits for the scanner, then reports decoded frame counts, invalid bytes and oversized dimensions", async ({
  rustfs,
  onTestFinished,
}) => {
  const harness = await createApiTestHarness({
    seed: true,
    agent: { adapter: fakeText(), attachmentInputs: { image: "data" } },
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    fileScanner: {
      async scan() {
        return "clean";
      },
    },
  });
  onTestFinished(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const thread = randomUUID();
  const gif = await animation("gif");
  const webp = await animation("webp");
  const large = await sharp({
    create: { width: 8000, height: 5001, channels: 3, background: "#fff" },
  })
    .png()
    .toBuffer();
  const drafts = [
    await uploadAgentDraft(user, thread, gif, "motion.gif", "image/gif"),
    await uploadAgentDraft(user, thread, webp, "motion.webp", "image/webp"),
    await uploadAgentDraft(user, thread, png.subarray(0, 50), "bad.png", "image/png"),
    await uploadAgentDraft(user, thread, large, "too-large.png", "image/png"),
  ];
  for (const draft of drafts) {
    expect(await (await draft.confirm()).json()).toMatchObject({
      fileStatus: "pending_scan",
      canSend: false,
      reasonCode: "SCAN_PENDING",
    });
  }
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    { enableExports: false, enableImports: false },
  );
  const status = async () =>
    (
      await user.json(agentAttachmentPath(thread) + "/status", "POST", {
        attachmentIds: drafts.map((d) => d.fileId),
      })
    ).json() as Promise<{ probeStatus: string }[]>;
  await waitForCondition(
    async () => (await status()).every((item) => ["passed", "rejected"].includes(item.probeStatus)),
    15_000,
  );
  expect(await status()).toMatchObject([
    { probeStatus: "passed", canSend: true, facts: { frames: 2 } },
    { probeStatus: "passed", canSend: true, facts: { frames: 2 } },
    { probeStatus: "rejected", canSend: false, reasonCode: "INVALID_IMAGE" },
    { probeStatus: "rejected", canSend: false, reasonCode: "PIXEL_LIMIT" },
  ]);
  expect(await (await drafts[2]!.confirm()).json()).toMatchObject({ probeStatus: "rejected" });
});

async function animation(format: "gif" | "webp") {
  const first = Buffer.from([255, 0, 0]);
  const second = Buffer.from([0, 0, 255]);
  const pixels = Buffer.concat([
    Buffer.alloc(24 * 24 * 3, first),
    Buffer.alloc(24 * 24 * 3, second),
  ]);
  return sharp(pixels, { raw: { width: 24, height: 48, pageHeight: 24, channels: 3 } })
    .toFormat(format, { delay: [50, 50] })
    .toBuffer();
}
it("requires an exact visual model and uses signed images when storage has a public endpoint", async ({
  rustfs,
  onTestFinished,
}) => {
  const harness = await createApiTestHarness({
    seed: true,
    agent: {},
    objectStorage: createS3ObjectStorageClient(rustfs.config),
  });
  onTestFinished(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  const fileId = await uploadAttachment(user, png, "ready.png", {
    mimeType: "image/png",
    bizType: "standalone",
  });
  const capabilities = async (query = "") =>
    (
      (await (await user.request(base + "/capabilities" + query)).json()) as {
        formats: { mimeType: string }[];
      }
    ).formats.filter((f) => f.mimeType.startsWith("image/"));
  expect(await capabilities()).toEqual([]);
  const id = randomUUID();
  const connectionId = randomUUID();
  await harness.db.insert(schema.agentModelConnections).values({
    id: connectionId,
    provider: "openai",
    accountId: "",
    gatewayId: "",
    name: "Visual",
    baseUrl: "https://api.openai.com/v1",
  });
  await harness.db.insert(schema.agentModels).values({
    id,
    connectionId,
    name: "unknown-model",
    displayName: "Visual",
    type: "llm",
    supportsVision: false,
    enabled: true,
  });
  await harness.db
    .insert(schema.agentModelAssignments)
    .values({ slot: "chat", modelId: id, api: "responses" });
  expect(await capabilities()).toEqual([]);
  expect(
    await (await user.json(base + "/candidates/check", "POST", { attachmentIds: [fileId] })).json(),
  ).toMatchObject([{ reasonCode: "MODEL_UNSUPPORTED", canSend: false }]);
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);

  const visualId = randomUUID();
  const disabledId = randomUUID();
  const textId = randomUUID();
  await harness.db.insert(schema.agentModels).values([
    {
      id: visualId,
      connectionId,
      name: "gpt-4o",
      displayName: "Override",
      type: "llm",
      supportsVision: true,
      enabled: true,
    },
    {
      id: disabledId,
      connectionId,
      name: "gpt-4o-mini",
      displayName: "Disabled",
      type: "llm",
      supportsVision: true,
      enabled: false,
    },
    {
      id: textId,
      connectionId,
      name: "gpt-4.1-mini",
      displayName: "Text",
      type: "llm",
      supportsVision: false,
      enabled: true,
    },
  ]);
  const query = `?modelId=${visualId}`;
  const presign = () =>
    user.json(base + "/presign-upload" + query, "POST", {
      fileName: "test.png",
      mimeType: "image/png",
      sizeBytes: png.length,
    });
  const checkOverride = () =>
    user.json(base + "/candidates/check" + query, "POST", { attachmentIds: [fileId] });
  const setPolicy = async (enabled: boolean) => {
    expect(
      (
        await user.json("/api/agents/settings/agent", "PATCH", {
          [allowSessionModelOverrideSetting.key]: enabled,
        })
      ).status,
    ).toBe(200);
  };
  await setPolicy(false);
  expect((await user.request(base + "/capabilities" + query)).status).toBe(403);
  expect((await presign()).status).toBe(403);
  expect((await checkOverride()).status).toBe(403);
  await setPolicy(true);
  for (const invalid of [disabledId, randomUUID(), "invalid", visualId + "&reasoningEffort=high"]) {
    expect((await user.request(base + "/capabilities?modelId=" + invalid)).status).toBe(400);
  }
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
  expect(await capabilities(query)).toHaveLength(4);
  expect((await presign()).status).toBe(201);
  expect((await checkOverride()).status).toBe(202);
  expect(await capabilities()).toEqual([]);
  await harness.db
    .update(schema.agentModels)
    .set({ name: "gpt-4.1", supportsVision: true })
    .where(eq(schema.agentModels.id, id));
  expect(await capabilities()).toHaveLength(4);
  const input = (storage: typeof harness.objectStorage) =>
    createAgentModelSource(harness, [], undefined, storage.publicEndpoint).loadAttachmentInputs();
  expect(await input(harness.objectStorage)).toMatchObject({ image: "data" });
  const storage = createS3ObjectStorageClient({
    ...rustfs.config,
    publicEndpoint: "https://files.example.com",
  });
  onTestFinished(() => storage.close());
  expect(await input(storage)).toMatchObject({ image: "url" });
  const check = await user.json(base + "/candidates/check", "POST", { attachmentIds: [fileId] });
  expect(check.status).toBe(202);
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    { enableExports: false, enableImports: false },
  );
  const status = async (selection = "") =>
    (
      (await (
        await user.json(base + "/status" + selection, "POST", { attachmentIds: [fileId] })
      ).json()) as {
        probeStatus: string;
        canSend: boolean;
      }[]
    )[0]!;
  await waitForCondition(async () => (await status()).canSend, 10_000);
  expect(await capabilities(`?modelId=${textId}`)).toEqual([]);
  expect(await status(`?modelId=${textId}`)).toMatchObject({
    canSend: false,
    reasonCode: "MODEL_UNSUPPORTED",
  });
  await harness.db
    .update(schema.agentModels)
    .set({ supportsVision: false })
    .where(eq(schema.agentModels.id, id));
  expect(await status(query)).toMatchObject({ canSend: true });
  expect(await status()).toMatchObject({
    probeStatus: "passed",
    canSend: false,
    reasonCode: "MODEL_UNSUPPORTED",
  });
  await harness.db
    .update(schema.agentModels)
    .set({ supportsVision: true })
    .where(eq(schema.agentModels.id, id));
  expect(await status()).toMatchObject({ probeStatus: "passed", canSend: true });
});
it("delivers only oriented WebP data in the submitted order, with an explicit first-frame notice and no media in history", async ({
  chat: { user, threadId, startWorkers, adapter, harness, send },
}) => {
  const photo = await sharp({
    create: { width: 2450, height: 1200, channels: 3, background: "#ff0000" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const drafts = [
    await uploadAgentDraft(user, threadId, photo, "photo.jpg", "image/jpeg"),
    await uploadAgentDraft(user, threadId, "BETWEEN-THE-IMAGES", "context.txt"),
    await uploadAgentDraft(user, threadId, await animation("webp"), "motion.webp", "image/webp"),
    await uploadAgentDraft(user, threadId, await animation("gif"), "motion.gif", "image/gif"),
  ];
  for (const draft of drafts) expect((await draft.confirm()).status).toBe(200);
  await startWorkers();
  for (const draft of drafts)
    await waitForCondition(
      async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
      10_000,
    );
  let content: unknown;
  adapter.setResponses([
    ({ request }) => {
      content = request.messages.findLast((m) => m.role === "user")?.content;
      return { text: "Images received" };
    },
  ]);
  const response = await send(drafts.map((d) => d.fileId));
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain("Images received");
  expect(stream).not.toMatch(/BETWEEN-THE-IMAGES|UklGR|Signature=/);
  expect(content).toMatchObject([
    { type: "text", content: expect.stringContaining("photo.jpg") },
    { type: "image", source: { type: "data", mimeType: "image/webp" } },
    {
      type: "text",
      content: expect.stringMatching(/BETWEEN-THE-IMAGES[\s\S]*motion.webp[\s\S]*first frame/i),
    },
    { type: "image", source: { type: "data", mimeType: "image/webp" } },
    { type: "text", content: expect.stringMatching(/motion.gif[\s\S]*first frame/i) },
    { type: "image", source: { type: "data", mimeType: "image/webp" } },
  ]);
  const parts = content as { source?: { value: string } }[];
  for (const index of [1, 3, 5]) {
    const data = Buffer.from(parts[index]!.source!.value, "base64");
    const image = sharp(data);
    const info = await image.metadata();
    expect(info.format).toBe("webp");
    expect(info.width).toBe(index === 1 ? 1003 : 24);
    expect(info.height).toBe(index === 1 ? 2048 : 24);
    expect(info.orientation).toBeUndefined();
    expect(info.exif).toBeUndefined();
    expect(info.pages ?? 1).toBe(1);
    const [r, , b] = await image.resize(1).raw().toBuffer();
    expect(r).toBeGreaterThan(220);
    expect(b).toBeLessThan(25);
  }
  const history = JSON.stringify(
    await harness.db.select({ value: schema.agentMessages.value }).from(schema.agentMessages),
  );
  expect(history).not.toMatch(/UklGR|BETWEEN-THE-IMAGES|Signature=|first frame|modelBytes/);
  expect(await harness.db.$count(schema.sysFiles)).toBe(4);
  expect(await harness.db.$count(schema.agentAttachmentDerivatives)).toBe(0);
});
it("renews only the remaining thumbnail after access to a Business Attachment is withdrawn", async ({
  chat: { user: admin, base, threadId, startWorkers, adapter, harness, turn },
}) => {
  const participant = createAttachmentParticipantFactory(harness, admin);
  const permissions = [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS];
  const { session, roleId } = await participant(
    "image_reader",
    [...permissions, PERMISSIONS.EXAMPLE_ATTACHMENT_READ],
    "ALL",
  );
  const business = await uploadAttachment(admin, png, "record.png", { mimeType: "image/png" });
  expect(
    (
      await admin.json(records, "POST", {
        recordNo: "PRIVATE",
        body: [],
        supplements: [business],
      })
    ).status,
  ).toBe(201);
  const draft = await uploadAgentDraft(session, threadId, png, "own.png", "image/png");
  await draft.confirm();
  await session.json(base + "/candidates/check", "POST", { attachmentIds: [business] });
  const attachmentIds = [business, draft.fileId];
  await startWorkers();
  await waitForCondition(async () => {
    const status = await session.json(base + "/status", "POST", { attachmentIds });
    return ((await status.json()) as { canSend: boolean }[]).every((item) => item.canSend);
  }, 10000);
  const body = turn(attachmentIds);
  adapter.setResponses([{ text: "Received" }]);
  expect(await (await session.json("/api/agents/copilot/chat", "POST", body)).text()).toContain(
    "Received",
  );
  const messageId = body.messages[0]!.id;
  const preview = (ids: number[], original = false) =>
    session.json(base + "/previews", "POST", {
      messageId,
      attachmentIds: ids,
      original,
    });
  expect(await (await preview(attachmentIds)).json()).toMatchObject(
    attachmentIds.map((fileId) => ({ fileId })),
  );
  expect(
    (await admin.json(`/api/roles/${roleId}`, "PATCH", { permissionCodes: permissions })).status,
  ).toBe(200);
  const renewed = await preview(attachmentIds);
  expect(renewed.status).toBe(200);
  expect(await renewed.json()).toEqual([
    { fileId: draft.fileId, previewUrl: expect.any(String), expiresAt: expect.any(String) },
  ]);
  expect((await preview([business])).status).toBe(403);
  expect((await preview(attachmentIds, true)).status).toBe(403);
});

it("publishes one quota-bound thumbnail per original, renews it and retires it separately from a Standalone File", async ({
  chat: { user, base, threadId, startWorkers, adapter, harness, turn },
}) => {
  const photo = await sharp({
    create: { width: 2450, height: 1200, channels: 3, background: "#ff0000" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const fileId = await uploadAttachment(user, photo, "standalone.jpg", {
    mimeType: "image/jpeg",
    bizType: "standalone",
  });
  const ids = { attachmentIds: [fileId] };
  await user.json(base + "/candidates/check", "POST", ids);
  await startWorkers();
  await waitForCondition(
    async () =>
      ((await (await user.json(base + "/status", "POST", ids)).json()) as { canSend: boolean }[])[0]
        ?.canSend === true,
    10_000,
  );
  const body = turn([fileId]);
  adapter.setResponses([{ text: "Photo received" }]);
  expect(await (await user.json("/api/agents/copilot/chat", "POST", body)).text()).toContain(
    "Photo received",
  );
  const preview = () =>
    user.json(base + "/previews", "POST", { messageId: body.messages[0]!.id, ...ids });
  const limits = async (bytes: number) =>
    expect(
      (await user.json("/api/settings/limits", "PATCH", { [storageMaxBytesSetting.key]: bytes }))
        .status,
    ).toBe(200);
  await limits(photo.length);
  expect(await (await preview()).json()).toMatchObject({
    messageKey: "errors.storageQuotaExceeded",
  });
  const history = () => user.request("/api/agents/copilot/chat?threadId=" + threadId);
  expect(await (await history()).json()).toMatchObject({
    messages: [
      { metadata: { attachments: [{ fileId, previewError: "STORAGE_LIMIT" }] } },
      { role: "assistant" },
    ],
  });
  await limits(0);
  const urls = await Promise.all(
    [preview(), preview(), preview()].map(async (req) => {
      const res = await req;
      expect(res.status).toBe(200);
      return ((await res.json()) as { previewUrl: string }[])[0]!.previewUrl;
    }),
  );
  expect(new Set(urls.map((url) => new URL(url).pathname)).size).toBe(1);
  const bytes = Buffer.from(await (await fetch(urls[0]!)).arrayBuffer());
  expect(await sharp(bytes).metadata()).toMatchObject({ width: 157, height: 320, format: "webp" });
  const derivative = schema.agentAttachmentDerivatives;
  expect(await harness.db.select().from(derivative)).toMatchObject([
    { fileId, purpose: "thumbnail", sizeBytes: bytes.length, status: "ready" },
  ]);
  await limits(photo.length + bytes.length);
  const canReserve = async () =>
    user.json(base + "/presign-upload", "POST", {
      fileName: "next.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
    });
  expect((await canReserve()).status).toBe(400);
  const replay = await history();
  expect(replay.headers.get("cache-control")).toBe("private, no-store");
  expect(await replay.json()).toMatchObject({
    messages: [
      {
        metadata: {
          attachments: [{ fileId, previewUrl: expect.any(String), expiresAt: expect.any(String) }],
        },
      },
      { role: "assistant" },
    ],
  });
  expect(await (await user.request(base + "/candidates")).json()).toMatchObject({ total: 1 });
  const original = await user.request(
    base + "/" + fileId + "/download-url?messageId=" + body.messages[0]!.id,
  );
  const { downloadUrl } = (await original.json()) as { downloadUrl: string };
  expect(Buffer.from(await (await fetch(downloadUrl)).arrayBuffer()).equals(photo)).toBe(true);
  expect((await user.json("/api/agents/copilot/threads/" + threadId, "DELETE")).status).toBe(200);
  expect((await preview()).status).toBe(403);
  const purge = () =>
    harness.fileStorage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
  const failure = vi
    .spyOn(harness.objectStorage, "deleteObjects")
    .mockRejectedValueOnce(new Error("storage offline"));
  try {
    await purge();
    expect((await canReserve()).status).toBe(400);
  } finally {
    failure.mockRestore();
  }
  await purge();
  expect(await harness.db.$count(derivative)).toBe(0);
  expect((await fetch(urls[0]!)).ok).toBe(false);
  expect((await fetch(downloadUrl)).ok).toBe(true);
  expect((await canReserve()).status).toBe(201);
});

for (const api of ["responses", "chat-completions"] as const) {
  for (const transport of ["data", "url"] as const) {
    it(
      "encodes only the processed image through the real " + api + " adapter using " + transport,
      async ({ rustfs, onTestFinished }) => {
        const requests: Record<string, { content: unknown[] }[]>[] = [];
        const adapter = agentAdapter({
          model: "gpt-4.1",
          api,
          baseURL: "https://provider.invalid/v1",
          apiKey: "managed",
          reasoningEffort: null,
          async fetch(input, init) {
            const req = new Request(input, init);
            expect(req.url).toBe(
              "https://provider.invalid/v1/" +
                (api === "responses" ? "responses" : "chat/completions"),
            );
            requests.push((await req.json()) as Record<string, { content: unknown[] }[]>);
            const stream =
              api === "responses"
                ? 'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1,"total_tokens":2}}}\n\n'
                : 'data: {"id":"chatcmpl_1","object":"chat.completion.chunk","created":0,"model":"gpt-4.1","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
            return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
          },
        });
        const harness = await createApiTestHarness({
          seed: true,
          objectStorage: createS3ObjectStorageClient(rustfs.config),
          agent: { adapter, sampleRate: 0, attachmentInputs: { image: transport } },
        });
        onTestFinished(harness.dispose);
        const user = await harness.signIn("admin", "Admin123!");
        const thread = randomUUID();
        const photo = await sharp({
          create: { width: 2400, height: 1200, channels: 3, background: "#ff0000" },
        })
          .jpeg()
          .withMetadata()
          .toBuffer();
        const draft = await uploadAgentDraft(user, thread, photo, "source.jpg", "image/jpeg");
        await draft.confirm();
        await harness.startWorkers(
          parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
          { enableExports: false, enableImports: false },
        );
        await waitForCondition(
          async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
          10000,
        );
        const result = await user.json("/api/agents/copilot/chat", "POST", {
          ...agentTurn(thread, randomUUID()),
          messages: [{ id: randomUUID(), role: "user", content: "Describe this" }],
          forwardedProps: { attachmentIds: [draft.fileId] },
        });
        const events = await result.text();
        expect(events).not.toMatch(/UklGR|Signature=|source.jpg/);
        expect(requests).toHaveLength(1);
        const part = requests[0]!
          [api === "responses" ? "input" : "messages"]!.at(-1)!
          .content.at(-1) as { type: string; image_url: string | { url: string } };
        expect(part.type).toBe(api === "responses" ? "input_image" : "image_url");
        const value = typeof part.image_url === "string" ? part.image_url : part.image_url.url;
        const copies = await harness.db.select().from(schema.agentAttachmentDerivatives);
        let bytes: Buffer;
        if (transport === "url") {
          expect(copies).toMatchObject([
            { fileId: draft.fileId, status: "ready", purpose: "model" },
          ]);
          expect(new URL(value).pathname).toContain(copies[0]!.objectKey);
          expect(new URL(value).searchParams.has("X-Amz-Signature")).toBe(true);
          bytes = Buffer.from(await (await fetch(value)).arrayBuffer());
        } else {
          expect(value).toMatch(/^data:image\/webp;base64,/);
          expect(copies).toHaveLength(0);
          bytes = Buffer.from(value.split(",")[1]!, "base64");
        }
        const info = await sharp(bytes).metadata();
        expect(info).toMatchObject({ width: 2048, height: 1024, format: "webp" });
        expect(info.exif).toBeUndefined();
        expect(
          JSON.stringify(
            await harness.db
              .select({ value: schema.agentMessages.value })
              .from(schema.agentMessages),
          ),
        ).not.toContain(value);
      },
    );
  }
}

it("processes the same released File through a standalone Worker without running Worker code in the API", async ({
  chat: { harness, user, threadId },
  rustfs,
}) => {
  const draft = await uploadAgentDraft(user, threadId, png, "waiting.png", "image/png");
  expect(await (await draft.confirm()).json()).toMatchObject({
    probeStatus: "pending",
    canSend: false,
  });
  const { config } = rustfs;
  const worker = await startWorkerProcess({
    rawEnv: {
      NODE_ENV: "test",
      DATABASE_URL: harness.databaseUrl,
      REDIS_URL: harness.redisUri,
      AI_ENABLED: "true",
      AUTH_SECRET: TEST_SECRET,
      APP_URL: TEST_BASE_URL,
      FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
      S3_ENDPOINT: config.endpoint,
      S3_REGION: config.region,
      S3_BUCKET: config.bucket,
      S3_ACCESS_KEY: config.accessKey,
      S3_SECRET_KEY: config.secretKey,
      S3_FORCE_PATH_STYLE: "true",
      SHUTDOWN_DRAIN_DELAY_MS: "0",
    },
    signalTarget: { on: () => process, off: () => process },
    exit: () => undefined,
  });
  try {
    await waitForCondition(
      async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
      10000,
    );
    expect(await (await draft.status()).json()).toMatchObject({
      probeStatus: "passed",
      facts: { kind: "image", width: 10, height: 12, frames: 1 },
    });
  } finally {
    await worker.shutdown();
    worker.uninstall();
  }
});

const published = it.extend(
  "publication",
  async ({ chat: { user, harness, threadId, base, startWorkers, turn, adapter } }) => {
    const draft = await uploadAgentDraft(user, threadId, png, "source.png", "image/png");
    await draft.confirm();
    await startWorkers();
    await waitForCondition(
      async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
      10000,
    );
    const body = turn([draft.fileId]);
    adapter.setResponses([{ text: "Sent" }]);
    expect(await (await user.json("/api/agents/copilot/chat", "POST", body)).text()).toContain(
      "Sent",
    );
    const previews = (signal?: AbortSignal) =>
      user.request(base + "/previews", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId: body.messages[0]!.id, attachmentIds: [draft.fileId] }),
        signal,
      });
    const remove = async () =>
      expect((await user.json("/api/agents/copilot/threads/" + threadId, "DELETE")).status).toBe(
        200,
      );
    const purge = (now = new Date()) =>
      harness.fileStorage.purgeExpiredFiles({ now, exportCutoff: new Date(0) });
    return { previews, remove, purge, fileId: draft.fileId };
  },
);

published(
  "aborts the storage HEAD after a successful thumbnail PUT and releases the unpublished object",
  async ({ chat: { harness }, publication: { previews, purge } }) => {
    const controller = new AbortController();
    const storage = harness.objectStorage;
    const original = storage.headObject.bind(storage);
    const head = vi.spyOn(storage, "headObject").mockImplementationOnce((...args) => {
      controller.abort();
      return original(...args);
    });
    try {
      expect((await previews(controller.signal)).ok).toBe(false);
      await expect(head.mock.results[0]!.value).rejects.toMatchObject({ name: "AbortError" });
      const key = head.mock.calls[0]![0];
      expect((await original(key)).exists).toBe(true);
      await purge();
      expect((await original(key)).exists).toBe(false);
    } finally {
      head.mockRestore();
    }
  },
);

published(
  "retires the exact in-flight generation before the original and never publishes a cancelled PUT",
  async ({ chat: { harness }, publication: { previews, remove, purge } }) => {
    const original = harness.objectStorage.putObject.bind(harness.objectStorage);
    const written = Promise.withResolvers<string>();
    const resume = Promise.withResolvers<void>();
    const put = vi
      .spyOn(harness.objectStorage, "putObject")
      .mockImplementationOnce(async (input) => {
        const result = await original(input);
        written.resolve(input.key);
        await resume.promise;
        return result;
      });
    const request = previews();
    const copies = schema.agentAttachmentDerivatives;
    try {
      const key = await written.promise;
      expect(await harness.db.select().from(copies)).toMatchObject([
        { objectKey: key, status: "writing" },
      ]);
      await remove();
      await purge();
      expect(await harness.db.select().from(copies)).toMatchObject([
        { objectKey: key, status: "pending_cleanup" },
      ]);
      expect(await harness.db.$count(schema.sysFiles)).toBe(1);
      expect((await harness.objectStorage.headObject(key)).exists).toBe(true);
      resume.resolve();
      expect((await request).status).toBe(403);
      await purge();
      expect((await harness.objectStorage.headObject(key)).exists).toBe(false);
      expect(await harness.db.$count(copies)).toBe(0);
      expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
      const [retired] = await harness.db.select().from(schema.sysFiles);
      expect(retired?.status).toBe("cleaned");
      expect((await harness.objectStorage.headObject(retired!.objectKey)).exists).toBe(false);
    } finally {
      resume.resolve();
      put.mockRestore();
    }
  },
);

published(
  "recovers an unacknowledged PUT after its deadline and removes retired rule versions without signing them",
  async ({ chat: { harness }, publication: { previews, purge } }) => {
    const copies = schema.agentAttachmentDerivatives;
    expect((await previews()).status).toBe(200);
    const [copy] = await harness.db.select().from(copies);
    const key = copy!.objectKey!;
    // This is the durable state left by a process exit after PUT and before publication.
    const deadline = new Date(Date.now() + 30_000);
    await harness.db
      .update(copies)
      .set({ status: "writing", generatedAt: null, writeUntil: deadline })
      .where(eq(copies.generation, copy!.generation));
    await purge();
    expect((await harness.objectStorage.headObject(key)).exists).toBe(true);
    await purge(new Date(deadline.getTime() + 1));
    expect((await harness.objectStorage.headObject(key)).exists).toBe(false);
    expect(await harness.db.$count(copies)).toBe(0);
    expect((await previews()).status).toBe(200);
    const [previous] = await harness.db
      .update(copies)
      .set({ version: copy!.version - 1 })
      .where(eq(copies.fileId, copy!.fileId))
      .returning();
    const [url] = (await (await previews()).json()) as { previewUrl: string }[];
    expect(url!.previewUrl).not.toContain(previous!.objectKey);
    await purge();
    expect((await harness.objectStorage.headObject(previous!.objectKey!)).exists).toBe(false);
    expect(await harness.db.$count(copies)).toBe(1);
    expect((await fetch(url!.previewUrl)).ok).toBe(true);
  },
);

it("never sends the original or switches transport after the model image reservation is refused", async ({
  chat: { harness, threadId, user, attachmentInputs, adapter, send, startWorkers },
}) => {
  attachmentInputs.image = "url";
  const draft = await uploadAgentDraft(user, threadId, png, "source.png", "image/png");
  await draft.confirm();
  await startWorkers();
  await waitForCondition(
    async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
    10000,
  );
  expect(
    (await user.json("/api/settings/limits", "PATCH", { [storageMaxBytesSetting.key]: png.length }))
      .status,
  ).toBe(200);
  const put = vi.spyOn(harness.objectStorage, "putObject");
  const signed = vi.spyOn(harness.objectStorage, "createPresignedDownloadUrl");
  try {
    const response = await send([draft.fileId]);
    expect(await response.text()).not.toMatch(/Signature=|UklGR|source.png/);
    expect(adapter.state.callCount).toBe(0);
    expect(put).not.toHaveBeenCalled();
    expect(signed).not.toHaveBeenCalled();
    expect(await harness.db.$count(schema.agentAttachmentDerivatives)).toBe(0);
  } finally {
    put.mockRestore();
    signed.mockRestore();
  }
});

it("discards a candidate's delayed image facts after the selecting Session signs out", async ({
  chat: { user, harness, base, startWorkers },
}) => {
  const fileId = await uploadAttachment(user, png, "team.png", {
    mimeType: "image/png",
    bizType: "standalone",
  });
  const read = harness.objectStorage.readObject.bind(harness.objectStorage);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const pending = vi
    .spyOn(harness.objectStorage, "readObject")
    .mockImplementationOnce(async (key, options) => {
      started.resolve();
      await resume.promise;
      return read(key, options);
    });
  try {
    const ids = { attachmentIds: [fileId] };
    expect((await user.json(base + "/candidates/check", "POST", ids)).status).toBe(202);
    await startWorkers();
    await started.promise;
    expect((await user.json("/api/auth/sign-out", "POST")).status).toBe(200);
    resume.resolve();
    const probe = schema.agentAttachmentProbes;
    await waitForCondition(
      async () => Boolean(await harness.db.$count(probe, eq(probe.status, "failed"))),
      10000,
    );
    expect(await harness.db.select().from(probe)).toMatchObject([
      { fileId, requester: null, facts: null },
    ]);
    const renewed = await harness.signIn("admin", "Admin123!");
    expect((await renewed.json(base + "/candidates/check", "POST", ids)).status).toBe(202);
    await waitForCondition(
      async () => Boolean(await harness.db.$count(probe, eq(probe.status, "passed"))),
      10000,
    );
  } finally {
    resume.resolve();
    pending.mockRestore();
  }
});

it("does not inspect an old probe version or a thread claimed by another Agent before dispatch", async ({
  chat: { user, harness, threadId, base, startWorkers },
}) => {
  const draft = await uploadAgentDraft(user, threadId, png, "new.png", "image/png");
  await draft.confirm();
  const probe = schema.agentAttachmentProbes;
  await harness.db.update(probe).set({ version: 0 }).where(eq(probe.fileId, draft.fileId));
  expect(await (await draft.status()).json()).toMatchObject({
    probeStatus: "missing",
    canSend: false,
  });
  await draft.confirm();
  const fileId = await uploadAttachment(user, png, "available.png", {
    mimeType: "image/png",
    bizType: "standalone",
  });
  expect(
    (await user.json(base + "/candidates/check", "POST", { attachmentIds: [fileId] })).status,
  ).toBe(202);
  await harness.db
    .insert(schema.agentThreads)
    .values({ id: threadId, userId: harness.seeded!.superAdminUserId, agentId: "another" });
  const read = vi.spyOn(harness.objectStorage, "readObject");
  try {
    await startWorkers();
    await waitForCondition(
      async () => (await harness.db.$count(probe, eq(probe.attempt, 1))) === 2,
      10000,
    );
    await waitForCondition(
      async () => (await harness.db.$count(probe, eq(probe.status, "running"))) === 0,
      10000,
    );
    expect(await harness.db.$count(probe, eq(probe.status, "failed"))).toBe(2);
    expect(await harness.db.$count(probe, eq(probe.attempt, 0))).toBe(1);
    expect(read).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
  }
});
