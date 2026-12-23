import { randomUUID } from "node:crypto";
import type * as dns from "node:dns/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
  type RequestOptions,
} from "node:http";
import type * as https from "node:https";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";

import { type DbPool, schema } from "@tenson/db";
import { eq } from "drizzle-orm";
import { parseBody } from "hono/utils/body";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import * as observability from "../../../src/lib/observability";
import { startWorkerProcess } from "../../../src/lib/process-host";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest, records } from "../../support/attachments";
import { uploadAttachment } from "../../support/file-upload";
import {
  TEST_FIELD_ENCRYPTION_KEY,
  TEST_BASE_URL,
  TEST_SECRET,
  createApiTestHarness,
  waitForCondition,
} from "../../support/harness";
import { moveModel } from "../../support/model-target";
import { samplePdf } from "../../support/pdf";

const path = "/api/agents/models";
const connection = {
  name: "OpenAI PDF",
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  accountId: "",
  gatewayId: "",
};

// Keep the real DNS pinning, SDK serialization, credential injection and response
// handling. Only the TLS socket is routed to an isolated HTTP test origin.
let origin: string;
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof dns>()),
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("node:https", async (original) => {
  const { request } = await import("node:http");
  return {
    ...(await original<typeof https>()),
    request(
      url: URL,
      options: Pick<RequestOptions, "method" | "signal"> & { headers: Record<string, string> },
      receive: (response: IncomingMessage) => void,
    ) {
      return request(
        origin + url.pathname,
        { ...options, headers: { ...options.headers, host: url.host } },
        receive,
      );
    },
  };
});

const it = attachmentTest.extend("provider", async ({ rustfs }, { onCleanup }) => {
  const requests: { path: string; key?: string; body: Record<string, unknown> }[] = [];
  const remote = {
    uploadStatus: 200,
    lookupStatus: 200,
    deleteStatus: 200,
    confirmExpiry: true,
    lookupGate: undefined as Promise<void> | undefined,
    uploadGate: undefined as Promise<void> | undefined,
    deleteGate: undefined as Promise<void> | undefined,
  };
  let uploaded = 0;
  async function serve(req: IncomingMessage, res: ServerResponse) {
    const body = await buffer(req);
    if (req.headers.host !== "api.openai.com") {
      res.writeHead(400).end();
      return;
    }
    const route = req.method + " " + req.url;
    if (req.url?.startsWith("/v1/files")) {
      const form =
        req.method === "POST"
          ? await parseBody(
              new Request(origin + req.url, {
                method: "POST",
                body,
                headers: { "content-type": req.headers["content-type"]! },
              }),
            )
          : undefined;
      requests.push({
        path: route,
        key: req.headers.authorization,
        body: form ?? {},
      });
      const created = Math.floor(Date.now() / 1000);
      const id = form ? "file-remote-" + ++uploaded : req.url.split("/").at(-1);
      res.setHeader("content-type", "application/json");
      if (req.method === "DELETE") {
        await remote.deleteGate;
        res
          .writeHead(remote.deleteStatus)
          .end(JSON.stringify({ object: "file", id, deleted: remote.deleteStatus === 200 }));
        return;
      }
      if (form) await remote.uploadGate;
      else await remote.lookupGate;
      res.writeHead(form ? remote.uploadStatus : remote.lookupStatus).end(
        JSON.stringify({
          id,
          object: "file",
          created_at: created,
          expires_at: remote.confirmExpiry ? created + 86400 : undefined,
          bytes: 5000000,
          purpose: "user_data",
          filename: "attachment.pdf",
        }),
      );
      return;
    }
    const data = body.length ? JSON.parse(body.toString()) : {};
    requests.push({ path: route, key: req.headers.authorization, body: data });
    if (req.url === "/v1/responses") {
      res.setHeader("content-type", "text/event-stream");
      const events = [
        {
          type: "response.output_text.delta",
          item_id: "msg_1",
          content_index: 0,
          output_index: 0,
          delta: "Read page 1.",
        },
        {
          type: "response.completed",
          response: {
            id: "resp_1",
            status: "completed",
            model: data.model,
            output: [],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          },
        },
      ];
      res.end(
        events
          .map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n")
          .join(""),
      );
      return;
    }
    res.setHeader("content-type", "application/json");
    if (req.url === "/v1/embeddings") {
      res.end(
        JSON.stringify({
          object: "list",
          model: data.model,
          data: [{ object: "embedding", index: 0, embedding: [1, 0] }],
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }),
      );
      return;
    }
    if (req.url === "/v1/chat/completions") {
      if (data.stream) {
        res.setHeader("content-type", "text/event-stream");
        const event = {
          id: "chatcmpl_1",
          object: "chat.completion.chunk",
          created: 0,
          model: data.model,
        };
        const content = data.model === "gpt-4o" ? '{"memories":[]}' : "Read page 1.";
        const body = JSON.stringify({
          ...event,
          choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
        });
        res.end("data: " + body + "\n\ndata: [DONE]\n\n");
        return;
      }
      res.end(
        JSON.stringify({
          id: "memory",
          model: data.model,
          object: "chat.completion",
          created: 1,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: '{"memories":[]}' },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
      return;
    }
    res.writeHead(404).end();
  }
  const server = createServer((req, res) => {
    void serve(req, res).catch((error: Error) => res.destroy(error));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const harness = await createApiTestHarness({
    seed: true,
    enableDemoModules: true,
    agent: {},
    objectStorage: createS3ObjectStorageClient(rustfs.config),
  });
  onCleanup(async () => {
    await harness.dispose();
    server.close();
    server.closeAllConnections();
  });
  const user = await harness.signIn("admin", "Admin123!");
  async function register(name: string, type = "llm", supportsVision = type === "llm") {
    const request = await user.json(path, "POST", {
      name,
      type,
      supportsVision,
      displayName: "",
      enabled: true,
      connection: { ...connection, name, apiKey: "test-" + name },
    });
    expect(request.status).toBe(201);
    return (await request.json()) as { id: string; connectionId: string };
  }
  const model = await register("gpt-4.1");
  const memory = await register("gpt-4o");
  const vector = await register("text-embedding-3-small", "embedding");
  async function assign(
    api: "responses" | "chat-completions",
    modelId = model.id,
    reasoningEffort: "low" | null = null,
  ) {
    const language = { api: "chat-completions", modelId: memory.id, reasoningEffort: null };
    const saved = await user.json("/api/agents/settings/scenes", "PUT", {
      chat: { api, modelId, reasoningEffort },
      memory: { ...language, embeddingModelId: vector.id },
      evaluation: { ...language, samplePercent: 0 },
      attachmentTranscriptionModelId: null,
    });
    expect(saved.status).toBe(200);
  }
  await assign("responses");
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    { enableImports: false, enableExports: false },
  );
  const thread = randomUUID();
  const base = agentAttachmentPath(thread);
  const status = async (fileId: number) =>
    (await user.json(base + "/status", "POST", { attachmentIds: [fileId] })).json() as Promise<
      { canSend: boolean; probeStatus: string }[]
    >;
  async function prepare(pdf: Buffer, expected = "passed", recordNo?: string) {
    const fileId = await uploadAttachment(user, pdf, "sample.pdf", {
      mimeType: "application/pdf",
      bizType: recordNo ? "general_attachment" : "standalone",
    });
    if (recordNo) {
      expect(
        (await user.json(records, "POST", { recordNo, body: [fileId], supplements: [] })).status,
      ).toBe(201);
    }
    expect(
      (await user.json(base + "/candidates/check", "POST", { attachmentIds: [fileId] })).status,
    ).toBe(202);
    const probe = schema.agentAttachmentProbes;
    await waitForCondition(
      async () =>
        (
          await harness.db
            .select({ status: probe.status })
            .from(probe)
            .where(eq(probe.fileId, fileId))
        )[0]?.status === expected,
      15_000,
    );
    return fileId;
  }
  const send = async (fileId: number, threadId = randomUUID()) => {
    const res = await user.json("/api/agents/copilot/chat", "POST", {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content: "Please check the PDF" }],
      forwardedProps: { attachmentIds: [fileId] },
    });
    return { status: res.status, stream: await res.text(), threadId };
  };
  const remove = (thread: string) => user.json("/api/agents/copilot/threads/" + thread, "DELETE");
  const uploads = () => requests.filter((r) => r.path === "POST /v1/files");
  const deliveries = () => requests.filter((r) => r.path === "POST /v1/responses");
  const deletes = () => requests.filter((r) => r.path.startsWith("DELETE /v1/files/"));
  const update = (apiKey?: string) =>
    user.json(path + "/connections/" + model.connectionId, "PUT", { ...connection, apiKey });
  return {
    harness,
    user,
    register,
    requests,
    model,
    memory,
    assign,
    status,
    prepare,
    send,
    remove,
    uploads,
    deliveries,
    deletes,
    remote,
    update,
  };
});

it("selects native PDF input for Responses and pairs extracted text with scans via Chat Completions", async ({
  provider: { prepare, status, assign, send, requests },
}) => {
  const pdf = samplePdf(2, [1]);
  const id = await prepare(pdf);
  expect(await status(id)).toMatchObject([{ canSend: true, processingMode: "pdfInline" }]);
  expect((await send(id)).stream).toContain("Read page 1.");
  const native = requests.find((row) => row.path === "POST /v1/responses");
  expect(native?.key).toBe("Bearer test-gpt-4.1");
  expect(JSON.stringify(native?.body)).toContain(
    '"file_data":"data:application/pdf;base64,' + pdf.toString("base64") + '"',
  );
  expect(JSON.stringify(native?.body)).toContain('"filename":"attachment.pdf"');
  await assign("chat-completions");
  expect(await status(id)).toMatchObject([{ canSend: true, processingMode: "pdfImages" }]);
  expect((await send(id)).stream).toContain("Read page 1.");
  const cc = requests.find(
    (row) => row.path === "POST /v1/chat/completions" && row.body.model === "gpt-4.1",
  );
  expect(JSON.stringify(cc?.body)).toContain("中文测试1");
  expect(JSON.stringify(cc?.body)).toContain("image_url");
  expect(JSON.stringify(cc?.body)).toContain("pageImage");
  expect(JSON.stringify(cc?.body)).not.toMatch(/input_file|file_data|JVBERi/);
});

it("shares a 24-hour upload across concurrent chats, retains it through one unlink and deletes it after the last", async ({
  provider: {
    prepare,
    status,
    send,
    remote,
    uploads,
    deliveries,
    deletes,
    remove,
    harness,
    requests,
  },
}) => {
  const pdf = samplePdf(1, [], 5_000_000);
  const id = await prepare(pdf);
  expect(await status(id)).toMatchObject([{ canSend: true, processingMode: "pdfFile" }]);
  const gate = Promise.withResolvers<void>();
  remote.uploadGate = gate.promise;
  const both = Promise.all([send(id), send(id)]);
  try {
    await waitForCondition(
      async () => uploads().length > 0 && (await harness.db.$count(schema.sysAttachments)) === 2,
      5000,
    );
    expect(uploads()).toHaveLength(1);
  } finally {
    gate.resolve();
  }
  const [first, second] = await both;
  expect(first.stream).toContain("Read page 1.");
  expect(second.stream).toContain("Read page 1.");
  expect(uploads()).toHaveLength(1);
  expect(uploads()[0]).toMatchObject({
    key: "Bearer test-gpt-4.1",
    body: {
      purpose: "user_data",
      "expires_after[anchor]": "created_at",
      "expires_after[seconds]": "86400",
    },
  });
  const file = uploads()[0]!.body.file as File;
  expect(file.name).toBe("attachment.pdf");
  expect(Buffer.from(await file.arrayBuffer()).equals(pdf)).toBe(true);
  expect(deliveries()).toHaveLength(2);
  for (const delivered of deliveries()) {
    expect(JSON.stringify(delivered.body)).toContain('"file_id":"file-remote-1"');
    expect(JSON.stringify(delivered.body)).not.toMatch(/file_data|JVBERi/);
  }
  const memory = requests.filter(
    (r) => r.path.endsWith("chat/completions") || r.path.endsWith("embeddings"),
  );
  expect(memory.length).toBeGreaterThan(0);
  expect(JSON.stringify(memory)).not.toMatch(/sample.pdf|file-remote-|input_file|JVBERi/);
  const snapshots = await harness.db.select().from(schema.agentMessages);
  expect(
    JSON.stringify([first, second, snapshots], (_, v) => (typeof v === "bigint" ? String(v) : v)),
  ).not.toMatch(/file-remote-|JVBERi/);
  expect((await remove(first.threadId)).status).toBe(200);
  expect(await harness.db.select().from(schema.agentAttachmentProviderHandles)).toMatchObject([
    { status: "ready", expiresAt: expect.any(Date) },
  ]);
  expect(deletes()).toEqual([]);
  expect((await remove(second.threadId)).status).toBe(200);
  await waitForCondition(
    async () => (await harness.db.$count(schema.agentAttachmentProviderHandles)) === 0,
    10000,
  );
  expect(deletes()).toMatchObject([
    { path: "DELETE /v1/files/file-remote-1", key: "Bearer test-gpt-4.1" },
  ]);
  expect(await harness.db.$count(schema.sysFiles)).toBe(1);
});

const handles = schema.agentAttachmentProviderHandles;

it("rebuilds only after a confirmed missing file or expiry, never on an authentication failure", async ({
  provider: { prepare, send, remote, uploads, deliveries, harness },
}) => {
  const id = await prepare(samplePdf(2, [1], 5_000_000));
  await send(id);
  remote.lookupStatus = 401;
  const denied = await send(id);
  expect(denied.stream).not.toMatch(/Read page 1|file-remote-|test-gpt/);
  expect(uploads()).toHaveLength(1);
  expect(deliveries()).toHaveLength(1);
  remote.lookupStatus = 404;
  expect((await send(id)).stream).toContain("Read page 1.");
  expect(uploads()).toHaveLength(2);
  remote.lookupStatus = 200;
  await harness.db.update(handles).set({ expiresAt: new Date(0), nextAttemptAt: new Date(0) });
  expect((await send(id)).stream).toContain("Read page 1.");
  expect(uploads()).toHaveLength(3);
  expect(await harness.db.select().from(handles)).toMatchObject([
    { remoteId: "file-remote-3", status: "ready" },
  ]);
  const audit = await harness.db
    .select()
    .from(schema.sysAuditLogs)
    .where(eq(schema.sysAuditLogs.action, "agent:attachment:provider-cleanup"));
  expect(audit.map((row) => row.payload)).toEqual(
    expect.arrayContaining([
      { meta: { fileId: id, result: "absent" } },
      { meta: { fileId: id, result: "expired" } },
    ]),
  );
});

it("keeps a renamed connection, retires its copies on rotation and never deletes them using another version", async ({
  provider: { prepare, send, update, harness, uploads, deletes, deliveries, assign, memory },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000));
  await send(id);
  expect((await update()).status).toBe(200);
  expect((await send(id)).stream).toContain("Read page 1.");
  expect(uploads()).toHaveLength(1);
  expect((await update("new-key")).status).toBe(200);
  expect(await harness.db.select().from(handles)).toMatchObject([
    { status: "pending_cleanup", connectionVersion: 1 },
  ]);
  expect((await send(id)).stream).toContain("Read page 1.");
  await assign("responses", memory.id);
  expect((await send(id)).stream).toContain("Read page 1.");
  expect(uploads().map((r) => r.key)).toEqual([
    "Bearer test-gpt-4.1",
    "Bearer new-key",
    "Bearer test-gpt-4o",
  ]);
  expect(JSON.stringify(deliveries().at(-1)?.body)).toContain("file-remote-3");
  await waitForCondition(async () => {
    const [old] = await harness.db
      .select()
      .from(handles)
      .where(eq(handles.remoteId, "file-remote-1"));
    return old?.nextAttemptAt.getTime() === old?.expiresAt?.getTime();
  }, 10_000);
  expect(deletes()).toEqual([]);
  await harness.db
    .update(handles)
    .set({ expiresAt: new Date(0), nextAttemptAt: new Date(0) })
    .where(eq(handles.remoteId, "file-remote-1"));
  await waitForCondition(async () => (await harness.db.$count(handles)) === 2, 10_000);
  expect(deletes()).toEqual([]);
});

it("stops PDF delivery when the selected model changes connections during upload at the same access version", async ({
  provider: { prepare, send, model, harness, uploads, remote, deliveries },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000));
  const gate = Promise.withResolvers<void>();
  remote.uploadGate = gate.promise;
  const response = send(id);
  try {
    await waitForCondition(async () => uploads().length > 0, 5_000);
    await moveModel(harness, model.id);
  } finally {
    gate.resolve();
  }
  expect((await response).stream).not.toContain("Read page 1.");
  expect(deliveries()).toEqual([]);
});

it("keeps the late receipt after the last model is deleted without delivering it to any model", async ({
  provider: {
    prepare,
    send,
    assign,
    memory,
    model,
    harness,
    user,
    uploads,
    remote,
    deliveries,
    deletes,
  },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000));
  const gate = Promise.withResolvers<void>();
  remote.uploadGate = gate.promise;
  const response = send(id);
  try {
    await waitForCondition(async () => uploads().length > 0, 5_000);
    await assign("responses", memory.id);
    expect((await user.json(path + "/" + model.id, "DELETE")).status).toBe(200);
    expect(
      await harness.db.$count(
        schema.agentModelConnections,
        eq(schema.agentModelConnections.id, model.connectionId),
      ),
    ).toBe(0);
    expect(await harness.db.select().from(handles)).toMatchObject([
      { status: "pending_cleanup", remoteId: null },
    ]);
  } finally {
    gate.resolve();
  }
  expect((await response).stream).not.toContain("Read page 1.");
  expect(await harness.db.select().from(handles)).toMatchObject([
    {
      connectionId: model.connectionId,
      status: "pending_cleanup",
      remoteId: "file-remote-1",
      expiresAt: expect.any(Date),
    },
  ]);
  expect(deletes()).toEqual([]);
  expect(deliveries()).toEqual([]);
});

async function rejectRetirement(pool: DbPool) {
  await pool.query(`
    create function reject_retirement() returns trigger language plpgsql as $$
      begin raise exception 'Test retirement rollback'; end;
    $$;
    create trigger reject_retirement after update on agent_attachment_provider_handles
      for each row when (new.status='pending_cleanup') execute function reject_retirement();
  `);
}

it("rolls back final business detachment together with chat references and page derivatives when retirement fails", async ({
  provider: { prepare, send, harness, user },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000), "passed", "PDF-ROLLBACK");
  expect((await send(id)).stream).toContain("Read page 1.");
  const { db, pool } = harness;
  const copies = schema.agentAttachmentDerivatives;
  await db.insert(copies).values({
    fileId: id,
    purpose: "model",
    pageNumber: 1,
    version: 1,
    status: "ready",
    objectKey: randomUUID(),
    sizeBytes: 100,
  });
  await rejectRetirement(pool);
  expect((await user.json(records + "/PDF-ROLLBACK", "DELETE")).status).toBe(500);
  expect(await db.$count(schema.sysAttachments, eq(schema.sysAttachments.fileId, id))).toBe(2);
  expect(await db.select().from(schema.sysFiles).where(eq(schema.sysFiles.id, id))).toMatchObject([
    { expiresAt: null },
  ]);
  expect(await db.select().from(copies)).toMatchObject([{ status: "ready" }]);
  expect(await db.select().from(handles)).toMatchObject([{ status: "ready" }]);
});

it("retires only the last model's connection and restores all three rows if migration fails", async ({
  provider: { prepare, send, memory, model, harness, user },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000));
  await send(id);
  const extra = await user.json(path, "POST", {
    connectionId: model.connectionId,
    name: "gpt-4o",
    displayName: "",
    enabled: true,
    type: "llm",
    supportsVision: true,
  });
  expect(extra.status).toBe(201);
  const { id: extraId } = (await extra.json()) as { id: string };
  expect((await user.json(path + "/" + extraId, "DELETE")).status).toBe(200);
  const count = () =>
    harness.db.$count(
      schema.agentModelConnections,
      eq(schema.agentModelConnections.id, model.connectionId),
    );
  expect(await count()).toBe(1);
  expect(await harness.db.select().from(handles)).toMatchObject([{ status: "ready" }]);
  const move = () =>
    user.json(path + "/" + model.id, "PUT", {
      name: "gpt-4.1",
      type: "llm",
      supportsVision: true,
      displayName: "",
      enabled: true,
      connectionId: memory.connectionId,
    });
  await rejectRetirement(harness.pool);
  expect((await move()).status).toBe(500);
  expect(await count()).toBe(1);
  expect(
    await harness.db.select().from(schema.agentModels).where(eq(schema.agentModels.id, model.id)),
  ).toMatchObject([{ connectionId: model.connectionId }]);
  expect(await harness.db.select().from(handles)).toMatchObject([{ status: "ready" }]);
  await harness.pool.query("drop trigger reject_retirement on agent_attachment_provider_handles");
  expect((await move()).status).toBe(200);
  expect(await count()).toBe(0);
  expect(await harness.db.select().from(handles)).toMatchObject([{ status: "pending_cleanup" }]);
});

it("never publishes an unconfirmed expiry and retains an exception when immediate deletion also fails", async ({
  provider: { prepare, send, remote, harness, uploads, deliveries, deletes },
  onTestFinished,
}) => {
  const alert = vi.spyOn(observability, "captureApiException").mockReturnValue(undefined);
  onTestFinished(() => {
    alert.mockRestore();
  });
  remote.confirmExpiry = false;
  const id = await prepare(samplePdf(1, [], 5_000_000));
  await send(id);
  expect(deletes()).toHaveLength(1);
  expect(await harness.db.$count(handles)).toBe(0);
  remote.deleteStatus = 503;
  await send(id);
  expect(deletes()).toHaveLength(2);
  expect(await harness.db.select().from(handles)).toMatchObject([
    { status: "unconfirmed", remoteId: "file-remote-2", expiresAt: null },
  ]);
  remote.uploadStatus = 500;
  await send(id);
  expect(uploads()).toHaveLength(3);
  expect(deliveries()).toHaveLength(0);
  expect(await harness.db.$count(handles, eq(handles.status, "unconfirmed"))).toBe(2);
  const failures = alert.mock.calls.filter(
    ([, context]) => context?.scope === "agent:provider-cleanup",
  );
  expect(failures).toHaveLength(2);
  expect(failures[0]?.[1]?.extra).toEqual({ fileId: id });
  expect(JSON.stringify(failures)).not.toMatch(/file-remote-|test-gpt-|sample.pdf/);
});

it("applies page limits before real Responses encoding and preserves the model reasoning setting", async ({
  provider: { prepare, send, assign, deliveries, register },
}) => {
  const advanced = await register("gpt-5.2");
  await assign("responses", advanced.id, "low");
  const scan = await prepare(samplePdf(100, []));
  expect((await send(scan)).stream).toContain("Read page 1.");
  expect(deliveries()[0]?.body).toMatchObject({ store: false, reasoning: { effort: "low" } });
  expect(JSON.stringify(deliveries()[0]?.body)).toContain("file_data");
  const mixed = await prepare(
    samplePdf(
      101,
      Array.from({ length: 100 }, (_, i) => i + 2),
    ),
  );
  expect((await send(mixed)).stream).toContain("Read page 1.");
  const mixedRequest = JSON.stringify(deliveries().at(-1)?.body);
  expect(mixedRequest).toContain("中文测试101");
  expect(mixedRequest).toContain("input_image");
  expect(mixedRequest).not.toMatch(/file_id|file_data/);
  for (const pages of [101, 500]) {
    const id = await prepare(samplePdf(pages, [pages]));
    // Beyond the native limit, hundreds of scans cannot fit in one turn.
    expect((await send(id)).stream).toContain("ATTACHMENT_BUDGET_EXCEEDED");
  }
  const oversized = await prepare(samplePdf(501, [1]), "rejected");
  expect((await send(oversized)).status).toBe(400);
  expect(deliveries()).toHaveLength(2);
});

it("never sends Files IDs through a compatible gateway, even for an identical endpoint and model name", async ({
  provider: { prepare, send, user, assign, deliveries, uploads, status },
}) => {
  const scan = await prepare(samplePdf(1, []));
  const gateway = await user.json(path, "POST", {
    name: "gpt-4.1",
    type: "llm",
    supportsVision: false,
    displayName: "",
    enabled: true,
    connection: { ...connection, provider: "custom", name: "Compatible API", apiKey: "custom-key" },
  });
  expect(gateway.status).toBe(201);
  const { id: modelId } = (await gateway.json()) as { id: string };
  await assign("responses", modelId);
  expect(await status(scan)).toMatchObject([{ canSend: false, reasonCode: "NO_TEXT_LAYER" }]);
  const generic = await prepare(samplePdf(2, [1, 2], 5_000_000));
  expect((await send(generic)).stream).toContain("Read page 1.");
  const last = deliveries().at(-1);
  expect(last?.key).toBe("Bearer custom-key");
  expect(JSON.stringify(last?.body)).toContain("中文测试2");
  expect(JSON.stringify(last?.body)).not.toMatch(/input_file|file_id|file_data/);
  expect(uploads()).toEqual([]);
});

it("continues local cleanup during a slow delete and retries the original remote operation after a transient failure", async ({
  provider: { prepare, send, user, remote, deletes, remove, harness },
}) => {
  const id = await prepare(samplePdf(1, [], 5_000_000));
  const { threadId } = await send(id);
  const gate = Promise.withResolvers<void>();
  remote.deleteGate = gate.promise;
  remote.deleteStatus = 503;
  let lease = 0;
  try {
    expect((await remove(threadId)).status).toBe(200);
    await waitForCondition(async () => deletes().length === 1, 10_000);
    expect((await user.json("/api/files/" + id, "DELETE")).status).toBe(202);
    await harness.fileStorage.purgeExpiredFiles({ now: new Date(), exportCutoff: new Date(0) });
    expect(await harness.db.select().from(schema.sysFiles)).toMatchObject([{ status: "cleaned" }]);
    lease = (await harness.db.select().from(handles))[0]!.nextAttemptAt.getTime();
  } finally {
    gate.resolve();
  }
  await waitForCondition(
    async () =>
      deletes().length === 1 &&
      (await harness.db.select().from(handles))[0]!.nextAttemptAt.getTime() !== lease,
    5_000,
  );
  remote.deleteStatus = 404;
  await harness.db.update(handles).set({ nextAttemptAt: new Date(0) });
  await waitForCondition(async () => (await harness.db.$count(handles)) === 0, 10_000);
  expect(deletes()).toHaveLength(2);
  expect(deletes()[1]).toMatchObject({ key: "Bearer test-gpt-4.1", path: deletes()[0]!.path });
});

it("settles an independently recorded expiry when AI and object storage are disabled", async ({
  onTestFinished,
}) => {
  const harness = await createApiTestHarness();
  onTestFinished(harness.dispose);
  await harness.db.insert(handles).values({
    fileId: 777,
    connectionId: randomUUID(),
    provider: "openai",
    connectionVersion: 1,
    remoteId: "file-remote-expired",
    status: "pending_cleanup",
    expiresAt: new Date(0),
    nextAttemptAt: new Date(0),
  });
  const worker = await startWorkerProcess({
    rawEnv: {
      NODE_ENV: "test",
      DATABASE_URL: harness.databaseUrl,
      REDIS_URL: harness.redisUri,
      AI_ENABLED: "false",
      AUTH_SECRET: TEST_SECRET,
      APP_URL: TEST_BASE_URL,
      FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
      SHUTDOWN_DRAIN_DELAY_MS: "0",
    },
    signalTarget: { on: () => process, off: () => process },
    exit: () => undefined,
  });
  try {
    await waitForCondition(async () => (await harness.db.$count(handles)) === 0, 10_000);
  } finally {
    await worker.shutdown();
    worker.uninstall();
  }
  expect(await harness.db.select().from(schema.sysAuditLogs)).toMatchObject([
    {
      action: "agent:attachment:provider-cleanup",
      payload: { meta: { fileId: 777, result: "expired" } },
    },
  ]);
});

it("reserves both the text and the page images of a native PDF before any remote operation", async ({
  provider: { prepare, send, uploads, deliveries, harness },
}) => {
  const file = await prepare(
    samplePdf(
      90,
      Array.from({ length: 90 }, (_, i) => i + 1),
      5_000_000,
      "ABC".repeat(220),
    ),
  );
  const attempted = await send(file);
  expect(attempted.status).toBe(400);
  expect(attempted.stream).toContain("ATTACHMENT_BUDGET_EXCEEDED");
  expect(uploads()).toEqual([]);
  expect(deliveries()).toEqual([]);
  expect(await harness.db.$count(handles)).toBe(0);
  expect(await harness.db.$count(schema.agentMessages)).toBe(0);
});

it("rechecks source access after looking up a remote file, even if it was authorized when the HTTP call began", async ({
  provider: { prepare, send, deliveries, uploads, remote, requests, user, harness, deletes },
}) => {
  const fileId = await prepare(samplePdf(2, [2], 5_000_000), "passed", "PDF-REVOCATION");
  const first = await send(fileId);
  expect(first.stream).toContain("Read page 1.");
  const gate = Promise.withResolvers<void>();
  remote.lookupGate = gate.promise;
  const second = send(fileId);
  try {
    await waitForCondition(
      async () => requests.some((r) => r.path === "GET /v1/files/file-remote-1"),
      5_000,
    );
    expect((await user.json(records + "/PDF-REVOCATION", "DELETE")).status).toBe(200);
  } finally {
    gate.resolve();
  }
  expect((await second).stream).not.toContain("Read page 1.");
  const denied = await send(fileId);
  expect(denied.status).toBe(403);
  const history = await user.request("/api/agents/copilot/chat?threadId=" + first.threadId);
  expect(await history.text()).not.toMatch(/sample.pdf|file-remote-|中文测试/);
  expect(deliveries()).toHaveLength(1);
  expect(uploads()).toHaveLength(1);
  await waitForCondition(async () => (await harness.db.$count(handles)) === 0, 10_000);
  expect(deletes()).toHaveLength(1);
});
