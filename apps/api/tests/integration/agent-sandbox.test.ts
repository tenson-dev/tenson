import { randomUUID } from "node:crypto";
import { text } from "node:stream/consumers";

import type { SandboxRunRequest, SandboxRunResult } from "@tenson/agent/code-mode";
import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS, REDACTED_VALUE } from "@tenson/shared";
import sharp from "sharp";
import { afterAll, beforeAll, it, expect } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { createS3ObjectStorageClient } from "../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../support/agent-attachments";
import { agentTurn } from "../support/agent-turn";
import { attachmentTest } from "../support/attachments";
import { createAttachmentParticipantFactory } from "../support/file-upload";
import { createApiTestHarness, type ApiTestHarness, type TestSession } from "../support/harness";
import { createInMemoryObjectStorageClient } from "../support/in-memory-object-storage";
import { seedTestChatModel } from "../support/test-chat-model";

let available = true;
let dispatches = 0;
const timeoutResult: SandboxRunResult = {
  ok: false,
  timedOut: true,
  exitCode: null,
  stdout: "hello-private",
  stderr: "private",
  outputFiles: [],
  metrics: {
    durationMs: 1000,
    peakMemoryMb: 27,
    cpuTimeMs: 7,
    outputBytes: 20,
    truncatedStderr: false,
    truncatedStdout: false,
  },
};
const codeCall = {
  toolCalls: [{ name: "runCode", input: { language: "python", code: "print('sensitive-code')" } }],
};

let h: ApiTestHarness;
let admin: TestSession;
const adapter = fakeText();
const path = "/api/agents/settings/sandbox";
beforeAll(async () => {
  h = await createApiTestHarness({
    seed: true,
    agent: {
      adapter,
      sampleRate: 0,
      sandboxAllowedHosts: ["127.0.0.1:7999"],
      sandboxRunner: {
        probe: async () => ({ ok: available, latencyMs: 2 }),
        run: async () => {
          dispatches++;
          return timeoutResult;
        },
      },
    },
  });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  admin = await h.signIn("admin", "Admin123!");
});
afterAll(async () => h?.dispose());

const settings = {
  mode: "remote",
  endpoint: "http://127.0.0.1:7999",
  cpuLimit: 1,
  memoryMb: 128,
  diskMb: 64,
  timeoutMs: 1000,
  maxOutputBytes: 1024,
};
it("defaults off, protects the destination, and tests saved settings without echoing credentials", async () => {
  expect(await (await admin.request(path)).json()).toMatchObject({
    mode: "disabled",
    hasCredential: false,
  });
  expect(
    (await admin.json(path, "PUT", { ...settings, endpoint: "http://127.0.0.1:7000" })).status,
  ).toBe(400);
  expect(
    (
      await admin.json(path, "PUT", {
        ...settings,
        endpoint: "http://8.8.8.8",
        credential: "never-return-this",
      })
    ).status,
  ).toBe(400);
  const saved = await admin.json(path, "PUT", { ...settings, credential: "never-return-this" });
  expect(await saved.json()).toEqual({ ...settings, hasCredential: true });
  const { items } = (await (
    await admin.request("/api/logs/audit?action=agent:setting:update")
  ).json()) as { items: { id: number }[] };
  expect(items.length).toBeGreaterThan(0);
  for (const { id } of items) {
    const audit = await (await admin.request("/api/logs/audit/" + id)).text();
    expect(audit).not.toMatch(/never-return-this|credentialEncrypted/);
  }
  expect(
    (await admin.json(path, "PUT", { ...settings, endpoint: settings.endpoint + "/other" })).status,
  ).toBe(400);
  expect(await (await admin.request(path)).json()).toEqual({ ...settings, hasCredential: true });
  expect(await (await admin.request(path + "/test", { method: "POST" })).json()).toEqual({
    ok: true,
    latencyMs: 2,
  });
  expect(
    await (await admin.json(path, "PUT", { ...settings, credential: null })).json(),
  ).toMatchObject({ hasCredential: false });
});
const definitions = "/api/agents/definitions";
const chat = "/api/agents/copilot/chat";
async function enableCode(session: TestSession, enabled = true) {
  const [definition] = (await (await session.request(definitions)).json()) as Record<
    string,
    unknown
  >[];
  const { slug, isBuiltin, ...fields } = definition!;
  expect(isBuiltin).toBe(true);
  const saved = await session.json(definitions + "/" + slug, "PUT", {
    ...fields,
    codeModeEnabled: enabled,
  });
  expect(await saved.json()).toMatchObject({ codeModeEnabled: enabled });
}
it("offers execution only with a reachable platform, enabled definition and authorized non-impersonated Session", async () => {
  async function tools(session: TestSession) {
    let names: string[] = [];
    adapter.setResponses([
      ({ request }) => {
        names = request.tools?.map((t) => t.name) ?? [];
        return { text: "regular reply" };
      },
    ]);
    expect(
      await (await session.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))).text(),
    ).toContain("regular reply");
    return names;
  }
  expect((await admin.json(path, "PUT", { ...settings, credential: null })).status).toBe(200);
  await enableCode(admin, false);
  expect(await tools(admin)).not.toContain("runCode");
  await enableCode(admin);
  expect(await tools(admin)).toContain("runCode");
  const role = await admin.json("/api/roles", "POST", {
    name: "Reader",
    code: "reader",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  const user = await h.createUser({
    username: "reader",
    name: "Reader",
    email: "reader@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  expect(
    (
      await admin.json("/api/users/" + user.id, "PATCH", {
        roleIds: [((await role.json()) as { id: number }).id],
      })
    ).status,
  ).toBe(200);
  const reader = await h.signIn("reader", "Password123!");
  expect(await tools(reader)).not.toContain("runCode");
  expect((await reader.request(path)).status).toBe(403);
  available = false;
  expect(await tools(admin)).not.toContain("runCode");
  available = true;
  expect((await admin.json(path, "PUT", { ...settings, mode: "disabled" })).status).toBe(200);
  expect(await tools(admin)).not.toContain("runCode");
  const acting = await h.signIn("admin", "Admin123!");
  const response = await acting.json("/api/users/" + user.id + "/impersonate", "POST");
  expect(response.status).toBe(200);
  acting.applyResponse(response);
  expect((await acting.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))).status).toBe(403);
  expect((await acting.request(path + "/test", { method: "POST" })).status).toBe(403);
});
it("honors a platform shutdown between tool registration and dispatch", async () => {
  await enableCode(admin);
  expect((await admin.json(path, "PUT", settings)).status).toBe(200);
  const before = dispatches;
  let disabled = false;
  adapter.setResponses([
    async ({ request }) => {
      if (request.tools?.some((tool) => tool.name === "runCode")) {
        disabled = (await admin.json(path, "PUT", { ...settings, mode: "disabled" })).ok;
      }
      return codeCall;
    },
    { text: "done" },
  ]);
  await (await admin.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))).text();
  expect(disabled).toBe(true);
  expect(dispatches).toBe(before);
});
it("records only bounded execution metrics in Agent Run detail and Audit Log", async () => {
  await enableCode(admin);
  expect(
    (await admin.json(path, "PUT", { ...settings, maxOutputBytes: 5, credential: null })).status,
  ).toBe(200);
  adapter.setResponses([codeCall, { text: "timeout" }]);
  const run = randomUUID();
  const stream = await (await admin.json(chat, "POST", agentTurn(randomUUID(), run))).text();
  expect(stream).toContain("hello");
  expect(stream).not.toContain("private");
  const summary = {
    exitCode: null,
    timedOut: true,
    language: "python",
    durationMs: 1000,
    outputBytes: 5,
    truncated: true,
    peakMemoryMb: 27,
    cpuTimeMs: 7,
    outputFileCount: 0,
  };
  const detail = await (await admin.request("/api/agent/runs/" + run)).json();
  expect(detail).toMatchObject({ sandboxExecutions: [summary] });
  expect(JSON.stringify(detail)).not.toMatch(/sensitive-code|hello|private/);
  await expect
    .poll(async () => {
      const { items } = (await (
        await admin.request("/api/logs/audit?action=agent:code:execute")
      ).json()) as { items: { id: number }[] };
      if (!items[0]) return;
      return (await admin.request("/api/logs/audit/" + items[0].id)).json();
    })
    .toMatchObject({ payload: { meta: { ...summary, runId: run } } });
});

it("returns redacted streams without persisting files for a reader or a read-only automation", async ({
  onTestFinished,
}) => {
  const model = fakeText();
  const storage = createInMemoryObjectStorageClient();
  const harness = await createApiTestHarness({
    seed: true,
    objectStorage: storage,
    agent: {
      adapter: model,
      sampleRate: 0,
      sandboxAllowedHosts: ["127.0.0.1:7999"],
      sandboxRunner: {
        async run() {
          return {
            ...timeoutResult,
            ok: true,
            timedOut: false,
            exitCode: 0,
            stdout: "result sk-private-output",
            stderr: "warning tak_private_error",
            outputFiles: [
              {
                path: "result.txt",
                mimeType: "text/plain",
                content: Buffer.from("data"),
                sizeBytes: 4,
              },
            ],
          };
        },
      },
    },
  });
  onTestFinished(harness.dispose);
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
  );
  await seedTestChatModel(harness.db);
  const owner = await harness.signIn("admin", "Admin123!");
  await enableCode(owner);
  expect((await owner.json(path, "PUT", settings)).status).toBe(200);
  const reader = await createAttachmentParticipantFactory(harness, owner)("code_reader", [
    PERMISSIONS.AGENT_CHAT,
    PERMISSIONS.AGENT_CODE_EXECUTE,
    PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
  ]);
  const delivered: string[] = [];
  function respond() {
    model.setResponses([
      codeCall,
      ({ request }) => {
        delivered.push(JSON.stringify(request.messages));
        return { text: "finished" };
      },
    ]);
  }
  respond();
  const stream = await (
    await reader.session.json(chat, "POST", agentTurn(randomUUID(), randomUUID()))
  ).text();
  expect(delivered).toHaveLength(1);
  expect(storage.objects.size).toBe(0);
  expect(await harness.db.$count(schema.sysFiles)).toBe(0);

  respond();
  const base = "/api/agent/automations";
  const saved = await owner.json(base, "POST", {
    name: "Read only",
    status: "paused",
    agentSlug: "copilot",
    accessLevel: "read_only",
    cronExpression: "0 9 * * *",
    timezone: "UTC",
    prompt: "Run code",
  });
  expect(saved.status).toBe(201);
  const { id } = (await saved.json()) as { id: number };
  expect((await owner.json(base + "/" + id + "/run", "POST")).status).toBe(202);
  await expect.poll(() => delivered.length, { timeout: 10000 }).toBe(2);
  for (const result of [stream, ...delivered]) {
    expect(result).toContain("result " + REDACTED_VALUE);
    expect(result).toContain("warning " + REDACTED_VALUE);
    expect(result).not.toMatch(/sk-private-output|tak_private_error|result\.txt/);
  }
  expect(storage.objects.size).toBe(0);
  expect(await harness.db.$count(schema.sysFiles)).toBe(0);
});

attachmentTest(
  "mounts only authorized thread originals and signs only released outputs after scanning",
  async ({ rustfs, onTestFinished }) => {
    const model = fakeText();
    const requests: SandboxRunRequest[] = [];
    const scanned: string[] = [];
    const chart = await sharp({
      create: { width: 12, height: 8, channels: 3, background: "green" },
    })
      .png()
      .toBuffer();
    const file = (path: string, raw: string | Buffer, mimeType = "text/plain") => ({
      path,
      mimeType,
      content: Buffer.from(raw),
      sizeBytes: Buffer.byteLength(raw),
    });
    const harness = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
      fileScanner: {
        async scan(stream) {
          const data = await text(stream);
          scanned.push(data);
          return data === "infected" ? "infected" : "clean";
        },
      },
      agent: {
        adapter: model,
        sampleRate: 0,
        sandboxAllowedHosts: ["127.0.0.1:7999"],
        sandboxRunner: {
          async run(request) {
            requests.push(request);
            return {
              ...timeoutResult,
              ok: true,
              timedOut: false,
              exitCode: 0,
              stdout: "done",
              stderr: "",
              outputFiles: [
                file("report.txt", "released"),
                file("chart.png", chart, "image/png"),
                file("bad.txt", "infected"),
                file("unsafe.svg", "<svg/>", "image/svg+xml"),
                file("fake.png", "text", "image/png"),
              ],
            };
          },
        },
      },
    });
    onTestFinished(harness.dispose);
    await harness.startWorkers(
      parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    );
    const session = await harness.signIn("admin", "Admin123!");
    const thread = randomUUID();
    const other = randomUUID();
    async function submit(id: string, raw: string) {
      const draft = await uploadAgentDraft(session, id, raw, "data.txt");
      await draft.confirm();
      await expect
        .poll(async () => (await draft.status()).json(), { timeout: 10000 })
        .toMatchObject({ canSend: true });
      model.setResponses([{ text: "ready" }]);
      const response = await session.json(chat, "POST", {
        ...agentTurn(id, randomUUID()),
        messages: [{ id: randomUUID(), role: "user", content: "read" }],
        forwardedProps: { attachmentIds: [draft.fileId] },
      });
      expect(await response.text()).toContain("RUN_FINISHED");
      return draft.fileId;
    }
    await submit(other, "unrelated");
    const input = await submit(thread, "source");
    await session.json(path, "PUT", settings);
    await enableCode(session);
    model.setResponses([codeCall, { text: "finished" }]);
    const run = randomUUID();
    const stream = await (await session.json(chat, "POST", agentTurn(thread, run))).text();
    expect(requests[0]?.inputFiles).toMatchObject([
      { path: "inputs/" + input + "/data.txt", readOnly: true, content: Buffer.from("source") },
    ]);
    expect(scanned).toContain("infected");
    expect(stream).toContain("report.txt");
    expect(stream).not.toMatch(/bad.txt|unsafe.svg|fake.png|downloadUrl|previewUrl/);
    const detail = (await (await session.request("/api/agent/runs/" + run)).json()) as {
      sandboxExecutions: { outputFileIds: number[] }[];
    };
    expect(detail).toMatchObject({ sandboxExecutions: [{ outputFileCount: 2 }] });
    const id = detail.sandboxExecutions[0]!.outputFileIds[0];
    const history = (await (await session.request(chat + "?threadId=" + thread)).json()) as {
      messages: { parts: { resultMetadata?: { messageId: string; files: unknown[] } }[] }[];
    };
    const card = history.messages
      .flatMap((m) => m.parts)
      .find((p) => p?.resultMetadata?.files)?.resultMetadata;
    expect(card).toMatchObject({
      files: [
        { fileId: id, status: "ready" },
        { filename: "chart.png", status: "ready" },
      ],
    });
    const messageId = card!.messageId;
    const imageId = detail.sandboxExecutions[0]!.outputFileIds[1];
    const preview = await session.json(agentAttachmentPath(thread) + "/previews", "POST", {
      messageId,
      attachmentIds: [imageId],
    });
    const [thumbnail] = (await preview.json()) as { previewUrl: string }[];
    expect((await fetch(thumbnail!.previewUrl)).headers.get("content-type")).toBe("image/webp");
    const download = (target: string) =>
      session.request(
        agentAttachmentPath(target) + "/" + id + "/download-url?messageId=" + messageId,
      );
    expect((await download(other)).status).toBe(403);
    const { downloadUrl } = (await (await download(thread)).json()) as { downloadUrl: string };
    expect(await (await fetch(downloadUrl)).text()).toBe("released");
  },
  60000,
);
