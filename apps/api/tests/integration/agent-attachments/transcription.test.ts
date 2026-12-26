import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { fakeText } from "@tenson/agent/testing";
import { schema, createFieldCryptoKeyRing, FieldCryptoError } from "@tenson/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { createBullMQQueue, QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import { startWorkerProcess } from "../../../src/lib/runtime/process-host";
import {
  purgeTranscripts,
  readSegments,
} from "../../../src/modules/agent/attachments/transcription/store";
import { encryptCredential } from "../../../src/modules/agent/models/credentials";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest } from "../../support/attachments";
import {
  createApiTestHarness,
  createTestSession,
  waitForCondition,
  TEST_FIELD_ENCRYPTION_KEY,
  TEST_BASE_URL,
  TEST_SECRET,
} from "../../support/harness";
import { moveModel } from "../../support/model-target";
import { samplePdf } from "../../support/pdf";
import { transcriptionEndpoint, type Segment } from "../../support/transcription-endpoint";

async function recording(format: "wav" | "mp3" | "mp4", duration: number, silent = false) {
  await using dir = await mkdtempDisposable(join(tmpdir(), "speech-test-"));
  const target = join(dir.path, "test." + format);
  const args = ["-nostdin", "-v", "error"];
  if (format === "mp4")
    args.push("-f", "lavfi", "-i", "color=red:size=24x24:rate=1:duration=" + Math.ceil(duration));
  if (!silent) args.push("-f", "lavfi", "-i", "sine=sample_rate=16000:duration=" + duration);
  if (format === "mp4") args.push("-c:v", "mpeg4");
  await promisify(execFile)("ffmpeg", [...args, target]);
  return await readFile(target);
}

attachmentTest(
  "gates audio and MP4 on the optional assignment and a real track inspection before accepting a message",
  async ({ rustfs, onTestFinished }) => {
    const h = await createApiTestHarness({
      seed: true,
      modelAllowedHosts: ["127.0.0.1:11434"],
      objectStorage: createS3ObjectStorageClient(rustfs.config),
    });
    onTestFinished(h.dispose);
    const user = await h.signIn("admin", "Admin123!");
    const thread = randomUUID();
    const path = agentAttachmentPath(thread);
    const capabilities = async (query = "") =>
      (
        (await (await user.request(path + "/capabilities" + query)).json()) as {
          formats: { mimeType: string; processingMode: string }[];
        }
      ).formats.filter((item) => item.processingMode === "audio");
    expect(await capabilities()).toEqual([]);
    const presign = await user.json(path + "/presign-upload", "POST", {
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      sizeBytes: 1024,
    });
    expect(presign.status).toBe(400);
    expect(await presign.json()).toMatchObject({
      messageKey: "errors.attachmentTranscriptionMissing",
    });
    const models = "/api/agents/models";
    const create = await user.json(models, "POST", {
      name: "speech",
      type: "asr",
      enabled: true,
      displayName: "",
      connection: {
        name: "Speech",
        provider: "custom",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: "fixture-secret",
        accountId: "",
        gatewayId: "",
      },
    });
    expect(create.status).toBe(201);
    const { id, connectionId } = (await create.json()) as typeof schema.agentModels.$inferSelect;
    const register = async (type: string, name = type) => {
      const response = await user.json(models, "POST", {
        connectionId,
        type,
        name,
        enabled: true,
        displayName: "",
      });
      expect(response.status).toBe(201);
      return ((await response.json()) as { id: string }).id;
    };
    const chat = {
      modelId: await register("llm"),
      api: "chat-completions",
      reasoningEffort: null,
    };
    const saved = await user.json("/api/agents/settings/scenes", "PUT", {
      chat,
      memory: { ...chat, embeddingModelId: await register("embedding") },
      evaluation: { ...chat, samplePercent: 0 },
      knowledge: null,
      attachmentTranscriptionModelId: id,
    });
    expect(saved.status).toBe(200);
    const audio = await capabilities();
    const otherChat = await register("llm", "other-chat");
    expect(await capabilities(`?modelId=${otherChat}`)).toEqual(audio);
    expect(audio.map((item) => item.mimeType).sort()).toEqual([
      "audio/mpeg",
      "audio/wav",
      "video/mp4",
    ]);
    const confirm = async (format: "mp3" | "wav" | "mp4", content: Buffer) => {
      const mime = { mp3: "audio/mpeg", wav: "audio/wav", mp4: "video/mp4" }[format];
      const draft = await uploadAgentDraft(user, thread, content, "voice." + format, mime);
      const response = await draft.confirm();
      expect(await response.json()).toMatchObject({
        fileStatus: "ready",
        probeStatus: "pending",
        reasonCode: "PROBE_PENDING",
        canSend: false,
      });
      return draft;
    };
    const wav = await confirm("wav", await recording("wav", 600));
    const mp3 = await confirm("mp3", await recording("mp3", 3));
    const mp4 = await confirm("mp4", await recording("mp4", 60.03));
    const invalid = await confirm("mp4", await recording("mp4", 1, true));
    const tooLong = await confirm("wav", await recording("wav", 600.01));
    // Both inputs advertise a readable track and duration. The stream has an
    // unfinished RIFF header, and the shortened recording ends inside a sample.
    const { stdout } = await promisify(execFile)(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=sample_rate=16000:duration=1.5",
        "-f",
        "wav",
        "pipe:1",
      ],
      { encoding: "buffer" },
    );
    const streamed = await confirm("wav", stdout);
    const seekable = await recording("wav", 1.5);
    const truncated = await confirm("wav", seekable.subarray(0, -1001));
    const valid = await confirm("wav", seekable);
    const send = (attachmentIds: number[]) =>
      user.json("/api/agents/copilot/chat", "POST", {
        ...agentTurn(thread, randomUUID()),
        messages: [{ id: randomUUID(), role: "user", content: "Check the audio" }],
        forwardedProps: { attachmentIds },
      });
    // The Worker has not started. Even a manual request must not bind this File.
    expect((await send([wav.fileId])).status).toBe(409);
    await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }), {
      enableExports: false,
      enableImports: false,
    });
    const status = async (draft: typeof wav) => {
      let result: { probeStatus: string } | undefined;
      await waitForCondition(async () => {
        result = (await (await draft.status()).json()) as { probeStatus: string };
        return !["pending", "running"].includes(result.probeStatus);
      }, 15000);
      return result;
    };
    expect(await status(wav)).toMatchObject({
      processingMode: "audio",
      canSend: true,
      facts: { kind: "audio", container: "wav", audioDurationMs: 600000 },
    });
    expect(await status(mp3)).toMatchObject({
      canSend: true,
      facts: { kind: "audio", container: "mp3" },
    });
    expect(await status(mp4)).toMatchObject({
      canSend: true,
      facts: { container: "mp4", durationMs: 61000, audioDurationMs: 60030 },
    });
    expect(await status(invalid)).toMatchObject({
      probeStatus: "rejected",
      reasonCode: "NO_AUDIO_TRACK",
      canSend: false,
    });
    expect(await status(tooLong)).toMatchObject({
      probeStatus: "rejected",
      reasonCode: "DURATION_LIMIT",
      canSend: false,
    });
    expect(await status(valid)).toMatchObject({ canSend: true, facts: { audioDurationMs: 1500 } });
    for (const damaged of [streamed, truncated]) {
      expect(await status(damaged)).toMatchObject({
        probeStatus: "rejected",
        reasonCode: "INVALID_MEDIA",
        canSend: false,
      });
    }
    const rejected = await send([
      invalid.fileId,
      mp3.fileId,
      tooLong.fileId,
      streamed.fileId,
      truncated.fileId,
    ]);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({
      invalidAttachments: [
        { fileId: invalid.fileId, code: "NO_AUDIO_TRACK" },
        { fileId: tooLong.fileId, code: "DURATION_LIMIT" },
        { fileId: streamed.fileId, code: "INVALID_MEDIA" },
        { fileId: truncated.fileId, code: "INVALID_MEDIA" },
      ],
    });
    expect(await h.db.$count(schema.agentRuns)).toBe(0);
    expect(await h.db.$count(schema.sysAttachments)).toBe(0);
  },
);

const it = attachmentTest.extend("voice", async ({ rustfs }, { onCleanup }) => {
  const requests: Segment[] = [];
  const endpoint = { beforeResponse: async (_index: number) => {} };
  const { host, close } = await transcriptionEndpoint(async (segment) => {
    const index = requests.push(segment);
    await endpoint.beforeResponse(index);
    return {
      text: "ASR-PRIVATE-" + index + " 13812348888",
      usage: { type: "tokens", input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    };
  });
  const resources = new AsyncDisposableStack();
  resources.defer(close);
  onCleanup(() => resources.disposeAsync());
  const adapter = fakeText();
  const transcription = {
    modelId: randomUUID(),
    name: "speech",
    connectionId: randomUUID(),
    connectionVersion: 1,
  };
  const start = async ({ standalone = false, allowWorker = true } = {}) => {
    const h = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      modelAllowedHosts: [host],
      agent: {
        adapter,
        sampleRate: 0,
        attachmentInputs: { transcription, image: "data", pdf: { transport: "inline" } },
      },
    });
    resources.defer(h.dispose);
    await h.db.insert(schema.agentModelConnections).values({
      id: transcription.connectionId,
      name: "recording",
      provider: "custom",
      baseUrl: "http://" + host + "/v1",
      accountId: "",
      gatewayId: "",
      apiKeyEncrypted: encryptCredential(
        "private-test-key",
        transcription.connectionId,
        h.fieldCryptoKeyRing,
      ),
    });
    await h.db.insert(schema.agentModels).values({
      id: transcription.modelId,
      connectionId: transcription.connectionId,
      name: transcription.name,
      displayName: "",
      type: "asr",
      enabled: true,
    });
    const user = await h.signIn("admin", "Admin123!");
    if (standalone) {
      const { config } = rustfs;
      const worker = await startWorkerProcess({
        rawEnv: {
          NODE_ENV: "test",
          DATABASE_URL: h.databaseUrl,
          REDIS_URL: h.redisUri,
          AUTH_SECRET: TEST_SECRET,
          APP_URL: TEST_BASE_URL,
          FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
          AI_MODEL_ALLOWED_HOSTS: allowWorker ? host : "",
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
      resources.defer(async () => {
        await worker.shutdown();
        worker.uninstall();
      });
    } else {
      await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }), {
        enableExports: false,
        enableImports: false,
      });
    }
    const thread = randomUUID();
    const upload = async (duration = 600, format: "wav" | "mp3" | "mp4" = "wav") => {
      const draft = await uploadAgentDraft(
        user,
        thread,
        await recording(format, duration),
        "recording." + format,
        { wav: "audio/wav", mp3: "audio/mpeg", mp4: "video/mp4" }[format],
      );
      expect((await draft.confirm()).status).toBe(200);
      await waitForCondition(
        async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
        10000,
      );
      return draft.fileId;
    };
    const send = (id?: number, threadId: string = thread, runId: string = randomUUID()) =>
      user.json("/api/agents/copilot/chat", "POST", {
        ...agentTurn(threadId, runId),
        messages: [{ id: randomUUID(), role: "user", content: "Check what was said" }],
        ...(id ? { forwardedProps: { attachmentIds: [id] } } : {}),
      });
    return { h, user, thread, upload, send };
  };
  return { adapter, endpoint, requests, start, transcription, host };
});

it("transcribes ten bounded segments only after commit, reuses redacted intervals without extending them and meters each actual call", async ({
  voice: { adapter, start, requests },
}) => {
  const { h, upload, send, thread, user } = await start();
  const fileId = await upload();
  expect(requests).toHaveLength(0);
  const delivered: string[] = [];
  adapter.setResponses(
    Array.from({ length: 2 }, () => ({ request }) => {
      delivered.push(JSON.stringify(request.messages));
      return { text: "Recording verified" };
    }),
  );
  const stream = await (await send(fileId)).text();
  expect(stream).toContain("RUN_FINISHED");
  expect(requests).toHaveLength(10);
  for (const record of requests) {
    expect(record).toMatchObject({
      url: "/v1/audio/transcriptions",
      auth: "Bearer private-test-key",
      model: "speech",
      format: "RIFF",
    });
    expect(record.bytes).toBeGreaterThanOrEqual(1_920_000);
    expect(record.bytes).toBeLessThan(1_921_000);
  }
  expect(delivered[0]).toContain("ASR-PRIVATE-10");
  expect(delivered[0]).not.toContain("13812348888");
  expect(delivered[0]).toContain("540");
  expect(stream).toContain("ACTIVITY_SNAPSHOT");
  for (const stage of ["queued", "running", "completed"])
    expect(stream).toContain('"stage":"' + stage + '"');
  for (let i = 1; i <= 10; i++) expect(stream).toContain('"completed":' + i + ",");
  const transcripts = schema.agentAttachmentTranscripts;
  const cached = () => h.db.select().from(transcripts).orderBy(transcripts.startMs);
  const rows = await cached();
  expect(rows).toHaveLength(10);
  expect(rows[9]).toMatchObject({ startMs: 540000, endMs: 600000 });
  expect(rows[0]!.textEncrypted).toContain("aad1");
  expect(rows[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  expect(await (await send(fileId)).text()).toContain("Recording verified");
  expect(requests).toHaveLength(10);
  expect(delivered[1]).toContain("ASR-PRIVATE-10");
  expect(await cached()).toEqual(rows);
  await waitForCondition(
    async () =>
      (await h.db.$count(schema.usageEvents, eq(schema.usageEvents.metricCode, "ai.requests"))) ===
      12,
    10000,
  );
  const usage = (await h.db.select().from(schema.usageEvents)).filter(
    (row) => row.metadata?.activity === "attachment.transcription",
  );
  expect(usage.filter((row) => row.metricCode === "ai.requests")).toHaveLength(10);
  expect(usage.filter((row) => row.metricCode === "ai.tokens" && row.quantity === 6n)).toHaveLength(
    10,
  );
  const [run] = await h.db.select().from(schema.agentRuns).orderBy(schema.agentRuns.startedAt);
  for (const event of usage)
    expect(event).toMatchObject({ agentId: "copilot", traceId: run!.traceId });
  expect(
    JSON.stringify([
      stream,
      rows,
      await h.db.select({ value: schema.agentMessages.value }).from(schema.agentMessages),
    ]),
  ).not.toMatch(/ASR-PRIVATE|13812348888|private-test-key/);
  const ring = createFieldCryptoKeyRing({
    primaryKeyHex: "23".repeat(32),
    primaryVersion: "v2",
    legacyKeys: { v1: TEST_FIELD_ENCRYPTION_KEY },
  });
  const readWithRotatedKey = () => h.db.transaction((tx) => readSegments(tx, ring, rows[0]!, rows));
  expect((await readWithRotatedKey())?.[0]).toContain("ASR-PRIVATE-1");
  await h.db
    .update(transcripts)
    .set({ textEncrypted: rows[1]!.textEncrypted })
    .where(eq(transcripts.startMs, 0));
  await expect(readWithRotatedKey()).rejects.toBeInstanceOf(FieldCryptoError);
  expect((await user.json("/api/agents/copilot/threads/" + thread, "DELETE")).status).toBe(200);
  expect(await cached()).toEqual([]);
});

it("uses the standalone Worker for MP4, merges concurrent readers, ignores job replay and reopens only expired intervals on explicit lookup", async ({
  voice: { start, requests, adapter, endpoint },
  onTestFinished,
}) => {
  const { h, upload, send } = await start({ standalone: true });
  const id = await upload(125, "mp4");
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  endpoint.beforeResponse = () => gate.promise;
  adapter.setResponses([{ text: "Reader one" }, { text: "Reader two" }]);
  const first = await send(id);
  await waitForCondition(async () => requests.length === 1, 10000);
  const other = await send(id, randomUUID());
  const table = schema.agentAttachmentTranscriptionTasks;
  const task = async () => (await h.db.select().from(table))[0];
  await waitForCondition(async () => (await task())?.waiters.length === 2, 5000);
  const taskId = (await task())!.id;
  const queue = createBullMQQueue<{ taskId: string }>(
    h.redis,
    QUEUE_NAMES.ATTACHMENT_TRANSCRIPTIONS,
  );
  onTestFinished(() => queue.close());
  const job = await queue.getJob(taskId);
  expect(job?.data).toEqual({ taskId });
  await queue.add("replay", { taskId });
  gate.resolve();
  for (const response of [first, other]) expect(await response.text()).toContain("RUN_FINISHED");
  expect(requests).toHaveLength(3);
  expect(await task()).toBeUndefined();
  const transcriptionRequests = async () =>
    (await h.db.select().from(schema.usageEvents)).filter(
      (row) =>
        row.metadata?.activity === "attachment.transcription" && row.metricCode === "ai.requests",
    ).length;
  await expect.poll(transcriptionRequests, { timeout: 10000 }).toBe(3);
  const cache = schema.agentAttachmentTranscripts;
  await h.db.update(cache).set({ expiresAt: new Date(0) });
  let overview = "",
    excerpt = "";
  adapter.setResponses([
    ({ request }) => {
      overview = JSON.stringify(request.messages);
      return {
        toolCalls: [
          {
            id: "verify-range",
            name: "readAttachment",
            input: { fileId: id, startSeconds: 62, endSeconds: 73 },
          },
        ],
      };
    },
    ({ request }) => {
      excerpt = JSON.stringify(request.messages);
      return { text: "Verified" };
    },
  ]);
  const stream = await (await send()).text();
  expect(stream).toContain("Verified");
  expect(stream).not.toContain("ASR-PRIVATE");
  expect(overview).toContain("startSeconds");
  expect(overview).not.toContain("ASR-PRIVATE");
  expect(excerpt).toContain("ASR-PRIVATE-4");
  expect(excerpt).toContain("60s–120s");
  expect(requests).toHaveLength(4);
  await purgeTranscripts(h.db);
  expect(await h.db.select({ start: cache.startMs }).from(cache)).toEqual([{ start: 60000 }]);
  await expect.poll(transcriptionRequests, { timeout: 10000 }).toBe(4);
});

it("rejects a segment over the original User's request quota without charging a chat or dispatching a provider request", async ({
  voice: { start, requests, adapter },
}) => {
  const { h, user, upload, send } = await start();
  const [owner] = await h.db
    .select()
    .from(schema.sysUsers)
    .where(eq(schema.sysUsers.username, "admin"));
  const quota = await user.json("/api/metering/quotas", "POST", {
    scopeType: "user",
    scopeId: owner!.id,
    metricCode: "ai.requests",
    period: "minute",
    limit: 1,
  });
  expect(quota.status).toBe(201);
  const stream = await (await send(await upload(1, "mp3"))).text();
  expect(stream).toContain("QUOTA_EXCEEDED");
  expect(stream).toContain("RUN_ERROR");
  expect(requests).toHaveLength(0);
  expect(adapter.state.callCount).toBe(0);
  expect(await h.db.$count(schema.usageEvents)).toBe(0);
  expect(await h.db.$count(schema.agentAttachmentTranscripts)).toBe(0);
});

for (const reason of ["cancel", "revoke", "rotate", "timeout", "delete", "move"] as const) {
  it(
    "drops late responses and stops before the next paid segment on " + reason,
    async ({
      voice: { start, requests, adapter, endpoint, transcription, host },
      onTestFinished,
    }) => {
      const { h, user, thread, upload, send } = await start();
      const id = await upload(126);
      const gate = Promise.withResolvers<void>();
      onTestFinished(() => gate.resolve());
      endpoint.beforeResponse = async (index) => {
        if (index === 2) await gate.promise;
      };
      const runId = randomUUID();
      const deadline = new AbortController();
      if (reason === "timeout") {
        const timeout = AbortSignal.timeout.bind(AbortSignal);
        const hook = vi
          .spyOn(AbortSignal, "timeout")
          .mockImplementation((ms) => (ms === 300_000 ? deadline.signal : timeout(ms)));
        deadline.signal.addEventListener("abort", () => hook.mockRestore(), { once: true });
        onTestFinished(() => {
          hook.mockRestore();
        });
      }
      const response = await send(id, thread, runId);
      await waitForCondition(async () => requests.length === 2, 10000);
      if (reason === "cancel") {
        expect(
          (await user.json("/api/agents/copilot/chat?cancel=1", "POST", agentTurn(thread, runId)))
            .status,
        ).toBe(204);
      } else if (reason === "timeout") {
        deadline.abort(new DOMException("Run deadline reached", "TimeoutError"));
      } else if (reason === "move") {
        await moveModel(h, transcription.modelId);
      } else if (reason === "delete") {
        await h.db
          .delete(schema.agentModels)
          .where(eq(schema.agentModels.id, transcription.modelId));
        await h.db
          .delete(schema.agentModelConnections)
          .where(eq(schema.agentModelConnections.id, transcription.connectionId));
      } else if (reason === "revoke") {
        await h.db.delete(schema.sysSessions);
      } else {
        const updated = await user.json(
          "/api/agents/models/connections/" + transcription.connectionId,
          "PUT",
          {
            name: "recording",
            provider: "custom",
            baseUrl: "http://" + host + "/v1",
            accountId: "",
            gatewayId: "",
            apiKey: "rotated-test-key",
          },
        );
        expect(updated.status).toBe(200);
      }
      gate.resolve();
      const stream = await response.text();
      const expected = {
        move: "TARGET_CHANGED",
        rotate: "TARGET_CHANGED",
        delete: "TARGET_CHANGED",
        revoke: "ACCESS_REVOKED",
        timeout: '"stage":"timeout"',
        cancel: '"stage":"cancelled"',
      };
      expect(stream).toContain(expected[reason]);
      expect(adapter.state.callCount).toBe(0);
      expect(requests).toHaveLength(2);
      await waitForCondition(async () =>
        (await h.db.select().from(schema.agentAttachmentTranscriptionTasks)).every(
          (t) => !t.waiters.length,
        ),
      );
      await purgeTranscripts(h.db);
      expect(await h.db.$count(schema.agentAttachmentTranscripts)).toBe(
        reason === "rotate" || reason === "delete" || reason === "move" ? 0 : 1,
      );
      if (reason === "cancel" || reason === "timeout") {
        adapter.setResponses([{ text: "Recovered" }]);
        expect(await (await send(id)).text()).toContain("Recovered");
        expect(requests).toHaveLength(4);
      }
    },
  );
}

it(
  "keeps queued heartbeat offsets and charges the API Key's original Department on a standalone Worker after assignment changes",
  { timeout: 50_000 },
  async ({ voice: { start, requests, adapter, transcription }, onTestFinished }) => {
    const { h, user, thread } = await start({ standalone: true });
    const issued = await user.json("/api/me/api-keys", "POST", {
      name: "Transcription",
      permissions: AGENT_ATTACHMENT_UPLOAD_PERMISSIONS,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(issued.status).toBe(201);
    const { id, token } = (await issued.json()) as { id: string; token: string };
    const headers = { Authorization: "Bearer " + token };
    const bearer = createTestSession(h.app);
    const owner = {
      ...bearer,
      json: (path: string, method: "POST" | "PATCH" | "PUT" | "DELETE", body?: unknown) =>
        bearer.json(path, method, body, headers),
      request: (path: string) => bearer.request(path, { headers }),
    };
    const draft = await uploadAgentDraft(
      owner,
      thread,
      await recording("mp3", 2),
      "claim.mp3",
      "audio/mpeg",
    );
    expect((await draft.confirm()).status).toBe(200);
    await waitForCondition(
      async () => ((await (await draft.status()).json()) as { canSend: boolean }).canSend,
      10000,
    );
    const queue = createBullMQQueue<{ taskId: string }>(
      h.redis,
      QUEUE_NAMES.ATTACHMENT_TRANSCRIPTIONS,
    );
    await queue.pause();
    onTestFinished(async () => {
      await queue.resume();
      await queue.close();
    });
    const assignments = schema.agentModelAssignments;
    await h.db
      .insert(assignments)
      .values({ slot: "attachmentTranscription", modelId: transcription.modelId });
    const runId = randomUUID();
    adapter.setResponses([{ text: "Checked claim" }]);
    const response = await owner.json("/api/agents/copilot/chat", "POST", {
      ...agentTurn(thread, runId),
      messages: [{ role: "user", content: "Check", id: randomUUID() }],
      forwardedProps: { attachmentIds: [draft.fileId] },
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let stream = "";
    while ((stream.match(/"stage":"queued"/g) ?? []).length < 2) {
      const { value, done } = await reader.read();
      if (done) break;
      stream += decoder.decode(value);
    }
    expect(stream.match(/"stage":"queued"/g)).toHaveLength(2);
    const times = [...stream.matchAll(/"stage":"queued".*?"timestamp":(\d+)/g)].map((match) =>
      Number(match[1]),
    );
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(14_950);
    expect(requests).toHaveLength(0);
    expect(await h.db.$count(schema.usageEvents)).toBe(0);
    await h.db.delete(assignments).where(eq(assignments.slot, "attachmentTranscription"));
    await queue.resume();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stream += decoder.decode(value);
    }
    expect(stream).toContain("Checked claim");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.model).toBe("speech");
    const replay = await (
      await owner.request("/api/agents/copilot/chat?runId=" + runId + "&offset=3")
    ).text();
    expect(replay.match(/"stage":"queued"/g)).toHaveLength(1);
    expect(replay).toContain('"stage":"completed"');
    const [run] = await h.db.select().from(schema.agentRuns);
    const [account] = await h.db
      .select()
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, h.seeded!.superAdminUserId));
    await waitForCondition(
      async () =>
        (await h.db.$count(
          schema.usageEvents,
          eq(schema.usageEvents.metricCode, "ai.requests"),
        )) === 2,
      10000,
    );
    const usage = (await h.db.select().from(schema.usageEvents)).filter(
      (row) => row.metadata?.activity === "attachment.transcription",
    );
    expect(usage).toHaveLength(2);
    for (const row of usage)
      expect(row).toMatchObject({
        apiKeyId: id,
        userId: account!.id,
        deptId: account!.deptId,
        agentId: "copilot",
        traceId: run!.traceId,
      });
    expect(
      JSON.stringify(await h.db.select().from(schema.agentAttachmentTranscriptionTasks)),
    ).not.toContain(token);
  },
);

it("rejects a custom gateway the Worker cannot reach and records no inference", async ({
  voice: { start, requests, adapter },
}) => {
  const { h, upload, send } = await start({ standalone: true, allowWorker: false });
  const stream = await (await send(await upload(1))).text();
  expect(stream).toContain("TARGET_CHANGED");
  expect(adapter.state.callCount).toBe(0);
  expect(requests).toHaveLength(0);
  expect(await h.db.$count(schema.usageEvents)).toBe(0);
});

it("cleans expired encrypted segments after object storage is disconnected", async ({
  voice: { start, adapter, requests },
}) => {
  const { h, upload, send } = await start();
  adapter.setResponses([{ text: "Checked" }]);
  expect(await (await send(await upload(1))).text()).toContain("Checked");
  expect(requests).toHaveLength(1);
  const cache = schema.agentAttachmentTranscripts;
  expect(await h.db.$count(cache)).toBe(1);
  await h.db.update(cache).set({ expiresAt: new Date(0) });
  const worker = await startWorkerProcess({
    rawEnv: {
      NODE_ENV: "test",
      DATABASE_URL: h.databaseUrl,
      REDIS_URL: h.redisUri,
      AUTH_SECRET: TEST_SECRET,
      APP_URL: TEST_BASE_URL,
      FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
      SHUTDOWN_DRAIN_DELAY_MS: "0",
    },
    signalTarget: { on: () => process, off: () => process },
    exit: () => undefined,
  });
  try {
    await waitForCondition(async () => !(await h.db.$count(cache)), 5000);
    expect(requests).toHaveLength(1);
  } finally {
    await worker.shutdown();
    worker.uninstall();
  }
});

it("preserves user order around native images and PDF pages while inserting only the redacted speech segment", async ({
  voice: { adapter, start, requests },
}) => {
  const { h, user, thread, upload } = await start();
  const speechId = await upload(2);
  const screenshot = await sharp({
    create: { width: 110, height: 32, channels: 3, background: "#247bad" },
  })
    .png()
    .toBuffer();
  const page = samplePdf(1, [1]);
  const files = [
    await uploadAgentDraft(user, thread, "item,price\nPO-COPPER,63", "quote.csv", "text/csv"),
    await uploadAgentDraft(user, thread, screenshot, "order.png", "image/png"),
    await uploadAgentDraft(user, thread, page, "terms.pdf", "application/pdf"),
    await uploadAgentDraft(user, thread, "DELIVERY-ACCEPTED", "shipping.txt"),
  ] as const;
  for (const file of files) expect((await file.confirm()).status).toBe(200);
  for (const file of files)
    await waitForCondition(
      async () => ((await (await file.status()).json()) as { canSend: boolean }).canSend,
      15000,
    );

  // A transcript between two binary parts must stay next to its own position.
  // In particular it cannot be moved to a trailing text block or stored there.
  const ids = [files[0].fileId, files[1].fileId, speechId, files[2].fileId, files[3].fileId];
  const question = "Cross-check the order against the quote, call, terms and dispatch.";
  const messageId = randomUUID();
  const path = "/api/agents/copilot/chat";
  const send = () =>
    user.json(path, "POST", {
      ...agentTurn(thread, randomUUID()),
      messages: [{ id: messageId, role: "user", content: question }],
      forwardedProps: { attachmentIds: ids },
    });
  const delivered: unknown[] = [];
  adapter.setResponses([
    ({ request }) => {
      delivered.push(request.messages.findLast((message) => message.role === "user")?.content);
      return { text: "Order verified" };
    },
  ]);
  expect(requests).toHaveLength(0);
  const events = await (await send()).text();
  expect(events).toContain("RUN_FINISHED");
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toMatchObject([
    { type: "text", content: expect.stringMatching(/PO-COPPER[\s\S]*order\.png/) },
    {
      type: "image",
      source: { type: "data", mimeType: "image/webp", value: expect.stringMatching(/^UklGR/) },
    },
    {
      type: "text",
      content: expect.stringMatching(/recording\.wav[\s\S]*ASR-PRIVATE-1[\s\S]*terms\.pdf/),
    },
    {
      type: "document",
      source: {
        type: "data",
        mimeType: "application/pdf",
        value: Buffer.from(page).toString("base64"),
      },
    },
    { type: "text", content: expect.stringContaining("DELIVERY-ACCEPTED") },
  ]);
  expect(JSON.stringify(delivered)).not.toContain("13812348888");
  const retry = await send();
  expect(retry.status).toBe(409);
  expect(await retry.json()).toMatchObject({ reasonCode: "MESSAGE_ALREADY_COMMITTED", messageId });
  expect(requests).toHaveLength(1);
  const history = await (await user.request(path + "?threadId=" + thread)).json();
  expect(history).toMatchObject({
    messages: [
      { id: messageId, metadata: { attachments: ids.map((fileId) => ({ fileId })) } },
      {
        role: "activity",
        parts: [
          {
            type: "activity",
            activityType: "attachment.transcription",
            content: { fileIndex: 3, stage: "completed", completed: 1, total: 1 },
          },
        ],
      },
      { role: "assistant" },
    ],
  });
  const snapshots = await h.db
    .select({ value: schema.agentMessages.value })
    .from(schema.agentMessages);
  expect(JSON.stringify([events, history, snapshots])).not.toMatch(
    /PO-COPPER|ASR-PRIVATE|13812348888|DELIVERY-ACCEPTED|JVBERi|UklGR/,
  );
});
