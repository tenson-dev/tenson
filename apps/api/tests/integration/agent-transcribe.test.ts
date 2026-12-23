import { once } from "node:events";

import { serve } from "@hono/node-server";
import { schema } from "@tenson/db";
import {
  DATA_SCOPES,
  PERMISSIONS,
  VOICE_DICTATION_MAX_BYTES,
  VOICE_DICTATION_MAX_DURATION_SECONDS,
  VOICE_DICTATION_MAX_REQUEST_BYTES,
} from "@tenson/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { expect, it } from "vitest";

import {
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  waitForCondition,
} from "../support/harness";

const TRANSCRIBE_PATH = "/api/agents/transcribe";

function audioFormData(
  bytes: Uint8Array,
  type: string,
  filename = "dictation.webm",
  extra?: Record<string, string>,
) {
  const form = new FormData();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  form.set("audio", new Blob([copy], { type }), filename);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) form.set(k, v);
  }
  return form;
}

async function mockAsrServer(
  handler: (req: {
    auth?: string;
    model: string;
    mime: string;
    bytes: number;
  }) => Promise<{ status?: number; body: unknown }>,
) {
  const app = new Hono();
  app.post("/v1/audio/transcriptions", async (c) => {
    const parsed = await c.req.parseBody();
    const { model, file } = parsed;
    if (typeof model !== "string" || !(file instanceof File)) return c.body(null, 400);
    const result = await handler({
      auth: c.req.header("authorization"),
      model,
      mime: file.type,
      bytes: file.size,
    });
    return c.json(result.body as Record<string, unknown>, (result.status ?? 200) as 200);
  });
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await once(server, "listening");
  server.unref();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Mock ASR failed to start");
  return {
    host: `127.0.0.1:${address.port}`,
    close: () => {
      server.close();
    },
  };
}

async function configureAsr(
  user: ReturnType<typeof createTestSession>,
  host: string,
  apiKey = "secret-asr-key-12345",
) {
  const models = "/api/agents/models";
  const create = await user.json(models, "POST", {
    name: "whisper-local",
    type: "asr",
    enabled: true,
    displayName: "Whisper Local",
    connection: {
      name: "Dictation ASR",
      provider: "custom",
      baseUrl: `http://${host}/v1`,
      apiKey,
      accountId: "",
      gatewayId: "",
    },
  });
  expect(create.status).toBe(201);
  const { id: asrId, connectionId } = (await create.json()) as {
    id: string;
    connectionId: string;
  };
  const chatRes = await user.json(models, "POST", {
    connectionId,
    type: "llm",
    name: "chat-model",
    enabled: true,
    displayName: "",
  });
  expect(chatRes.status).toBe(201);
  const chatId = ((await chatRes.json()) as { id: string }).id;
  const saved = await user.json("/api/agents/settings/scenes", "PUT", {
    chat: { modelId: chatId, api: "chat-completions", reasoningEffort: null },
    memory: null,
    evaluation: null,
    attachmentTranscriptionModelId: asrId,
  });
  expect(saved.status).toBe(200);
}

async function createChatUser(
  h: Awaited<ReturnType<typeof createApiTestHarness>>,
  admin: ReturnType<typeof createTestSession>,
  username: string,
) {
  const roleRes = await admin.json("/api/roles", "POST", {
    name: `Chat ${username}`,
    code: `chat_${username}`,
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
    customDeptIds: [],
    status: "active",
  });
  expect(roleRes.status).toBe(201);
  const roleId = ((await roleRes.json()) as { id: number }).id;
  const userRes = await admin.json("/api/users", "POST", {
    username,
    name: username,
    password: "Password123!",
    email: `${username}@example.test`,
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [roleId],
    status: "active",
  });
  expect(userRes.status).toBe(201);
  const user = (await userRes.json()) as { id: string };
  const session = await h.signIn(username, "Password123!");
  return { user, session };
}

it("rejects dictation with 503 when attachmentTranscription Model Assignment is not configured", async ({
  onTestFinished,
}) => {
  const h = await createApiTestHarness({ seed: true, agent: {} });
  onTestFinished(h.dispose);
  const admin = await h.signIn("admin", "Admin123!");

  const res = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm"),
  });
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({
    code: "SERVICE_UNAVAILABLE",
    messageKey: "errors.attachmentTranscriptionMissing",
  });
});

it("blocks Impersonation and Users without agent:chat Permission", async ({ onTestFinished }) => {
  const h = await createApiTestHarness({ seed: true, agent: {} });
  onTestFinished(h.dispose);
  const admin = await h.signIn("admin", "Admin123!");

  expect(
    (
      await h.app.request(new URL(TRANSCRIBE_PATH, TEST_BASE_URL), {
        method: "POST",
        body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm"),
      })
    ).status,
  ).toBe(401);

  const noChatUser = await h.createUser({
    username: "no_chat_user",
    name: "No Chat",
    password: "Password123!",
    email: "no_chat_user@example.test",
    deptId: h.seeded!.rootDepartment.id,
  });
  const noChatSession = await h.signIn("no_chat_user", "Password123!");

  const denied = await noChatSession.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm"),
  });
  expect(denied.status).toBe(403);

  const impRes = await admin.json(`/api/users/${noChatUser.id}/impersonate`, "POST");
  expect(impRes.status).toBe(200);
  const impersonated = createTestSession(h.app, impRes.headers.getSetCookie());

  const blocked = await impersonated.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm"),
  });
  expect(blocked.status).toBe(403);
  expect(await blocked.json()).toMatchObject({ messageKey: "errors.impersonationReadOnly" });
});

it("validates multipart audio MIME allowlist, size limit, and duration limit with 400", async ({
  onTestFinished,
}) => {
  const asr = await mockAsrServer(async () => ({ body: { text: "unused" } }));
  onTestFinished(asr.close);
  const h = await createApiTestHarness({
    seed: true,
    agent: {},
    modelAllowedHosts: [asr.host],
  });
  onTestFinished(h.dispose);
  const admin = await h.signIn("admin", "Admin123!");
  await configureAsr(admin, asr.host);

  // Non-multipart request
  const nonMultipart = await admin.json(TRANSCRIBE_PATH, "POST", { audio: "abc" });
  expect([400, 415]).toContain(nonMultipart.status);

  // Missing audio file field
  const emptyForm = new FormData();
  const missingFile = await admin.request(TRANSCRIBE_PATH, { method: "POST", body: emptyForm });
  expect(missingFile.status).toBe(400);

  // Empty audio blob
  const emptyAudio = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array(0), "audio/webm"),
  });
  expect(emptyAudio.status).toBe(400);

  // Disallowed MIME type
  const badMime = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3]), "audio/flac", "clip.flac"),
  });
  expect(badMime.status).toBe(400);
  expect(await badMime.json()).toMatchObject({
    messageKey: "errors.voiceDictationUnsupportedFormat",
  });

  // Oversized audio file (> VOICE_DICTATION_MAX_BYTES, within raw request ceiling)
  const oversized = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array(VOICE_DICTATION_MAX_BYTES + 1), "audio/webm"),
  });
  expect(oversized.status).toBe(400);
  expect(await oversized.json()).toMatchObject({
    messageKey: "errors.voiceDictationFileTooLarge",
  });

  // Raw payload exceeding VOICE_DICTATION_MAX_REQUEST_BYTES is rejected at HTTP bodyLimit (413)
  const overRawLimit = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array(VOICE_DICTATION_MAX_REQUEST_BYTES + 1024), "audio/webm"),
  });
  expect(overRawLimit.status).toBe(413);
  expect(await overRawLimit.json()).toMatchObject({
    messageKey: "errors.bodyTooLarge",
  });

  // Duration over limit
  const overDuration = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm", "clip.webm", {
      durationSeconds: String(VOICE_DICTATION_MAX_DURATION_SECONDS + 1),
    }),
  });
  expect(overDuration.status).toBe(400);
  expect(await overDuration.json()).toMatchObject({
    messageKey: "errors.voiceDictationDurationLimit",
  });
});

it("transcribes audio via configured ASR, meters usage, normalizes codecs MIME, and does not persist attachments", async ({
  onTestFinished,
}) => {
  const seen: { auth?: string; model: string; mime: string; bytes: number }[] = [];
  const asr = await mockAsrServer(async (req) => {
    seen.push(req);
    return {
      body: {
        text: "  你好，帮我查一下用户列表 sk-leak-1234567890  ",
        usage: { input_tokens: 10, output_tokens: 15, total_tokens: 25 },
      },
    };
  });
  onTestFinished(asr.close);
  const h = await createApiTestHarness({
    seed: true,
    agent: {},
    meteringEnabled: true,
    modelAllowedHosts: [asr.host],
  });
  onTestFinished(h.dispose);
  await h.metering!.startWorker().waitUntilReady();
  const admin = await h.signIn("admin", "Admin123!");
  await configureAsr(admin, asr.host);

  const filesBefore = await h.db.$count(schema.sysFiles);

  const webmRes = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(
      new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]),
      "audio/webm;codecs=opus",
      "v.webm",
      { durationSeconds: "4.5" },
    ),
  });
  expect(webmRes.status).toBe(200);
  const webmBody = (await webmRes.json()) as { text: string };
  expect(webmBody.text).toContain("你好，帮我查一下用户列表");
  expect(webmBody.text).not.toContain("sk-leak-1234567890");
  expect(seen[0]).toMatchObject({
    auth: "Bearer secret-asr-key-12345",
    model: "whisper-local",
    mime: "audio/webm",
    bytes: 4,
  });

  const oggRes = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([0x4f, 0x67, 0x67, 0x53]), "audio/ogg;codecs=opus", "v.ogg"),
  });
  expect(oggRes.status).toBe(200);
  expect(seen[1]).toMatchObject({ mime: "audio/ogg" });

  // Verify no long-term file attachment persisted.
  expect(await h.db.$count(schema.sysFiles)).toBe(filesBefore);

  // Verify AI Metering recorded ai.requests and ai.tokens.
  await waitForCondition(
    async () =>
      (await h.db.$count(schema.usageEvents, eq(schema.usageEvents.metricCode, "ai.requests"))) >=
      2,
    10_000,
  );
  const events = (await h.db.select().from(schema.usageEvents)).filter(
    (e) => e.metadata?.activity === "voice.dictation",
  );
  expect(events.filter((e) => e.metricCode === "ai.requests")).toHaveLength(2);
  expect(events.filter((e) => e.metricCode === "ai.tokens" && e.quantity === 25n)).toHaveLength(2);
});

it("enforces AI Metering minute rate limit (429 + Retry-After) and monthly quota (402) before calling upstream ASR", async ({
  onTestFinished,
}) => {
  let called = 0;
  const asr = await mockAsrServer(async () => {
    called++;
    return { body: { text: "ok" } };
  });
  onTestFinished(asr.close);
  const h = await createApiTestHarness({
    seed: true,
    agent: {},
    meteringEnabled: true,
    modelAllowedHosts: [asr.host],
  });
  onTestFinished(h.dispose);
  const admin = await h.signIn("admin", "Admin123!");
  await configureAsr(admin, asr.host);

  // Minute window rate limit -> HTTP 429 with numeric Retry-After header.
  const { user: minuteUser, session: minuteSession } = await createChatUser(
    h,
    admin,
    "rate_dictation",
  );
  const minuteQuota = await admin.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: minuteUser.id,
    metricCode: "ai.requests",
    period: "minute",
    limit: 1,
  });
  expect(minuteQuota.status).toBe(201);

  const minuteFirst = await minuteSession.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/wav", "v.wav"),
  });
  expect(minuteFirst.status).toBe(200);
  expect(called).toBe(1);

  const minuteSecond = await minuteSession.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/wav", "v.wav"),
  });
  expect(minuteSecond.status).toBe(429);
  const retryAfter = Number(minuteSecond.headers.get("retry-after"));
  expect(Number.isFinite(retryAfter) && retryAfter > 0).toBe(true);
  expect(await minuteSecond.json()).toMatchObject({
    code: "RATE_LIMITED",
    messageKey: "errors.quotaRetry",
  });
  expect(called).toBe(1);

  // Monthly quota -> HTTP 402 with errors.quotaExceeded.
  const { user: monthUser, session: monthSession } = await createChatUser(
    h,
    admin,
    "quota_dictation",
  );
  const monthQuota = await admin.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: monthUser.id,
    metricCode: "ai.requests",
    period: "month",
    limit: 1,
  });
  expect(monthQuota.status).toBe(201);

  const monthFirst = await monthSession.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/wav", "v.wav"),
  });
  expect(monthFirst.status).toBe(200);
  expect(called).toBe(2);

  const monthSecond = await monthSession.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/wav", "v.wav"),
  });
  expect(monthSecond.status).toBe(402);
  expect(await monthSecond.json()).toMatchObject({
    code: "RATE_LIMITED",
    messageKey: "errors.quotaExceeded",
  });
  expect(called).toBe(2);
});

it("redacts upstream ASR errors and never leaks gateway bodies or credentials", async ({
  onTestFinished,
}) => {
  const secretLeak = "UPSTREAM_INTERNAL_SECRET_XYZ_secret-asr-key-12345";
  const asr = await mockAsrServer(async () => ({
    status: 500,
    body: { error: { message: secretLeak } },
  }));
  onTestFinished(asr.close);
  const h = await createApiTestHarness({
    seed: true,
    agent: {},
    modelAllowedHosts: [asr.host],
  });
  onTestFinished(h.dispose);
  const admin = await h.signIn("admin", "Admin123!");
  await configureAsr(admin, asr.host);

  const res = await admin.request(TRANSCRIBE_PATH, {
    method: "POST",
    body: audioFormData(new Uint8Array([1, 2, 3, 4]), "audio/webm"),
  });
  expect(res.status).toBe(503);
  const text = await res.text();
  expect(text).not.toContain("UPSTREAM_INTERNAL_SECRET_XYZ");
  expect(text).not.toContain("secret-asr-key-12345");
  expect(JSON.parse(text)).toMatchObject({
    code: "SERVICE_UNAVAILABLE",
    messageKey: "errors.voiceDictationFailed",
  });
});
