import { randomUUID } from "node:crypto";

import type { AttachmentInputs } from "@workspace/agent/server";
import { fakeText } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { inArray } from "drizzle-orm";
import { expect, vi } from "vitest";

import { parseWorkerEnv } from "../../../src/env";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { agentAttachmentPath, uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest } from "../../support/attachments";
import { uploadAttachment } from "../../support/file-upload";
import { createApiTestHarness, waitForCondition } from "../../support/harness";
import { samplePdf } from "../../support/pdf";

const path = "/api/agents/copilot/chat";
const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const inputs: AttachmentInputs = {};
  const harness = await createApiTestHarness({
    seed: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0, attachmentInputs: inputs },
  });
  onCleanup(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const threadId = randomUUID();
  const base = agentAttachmentPath(threadId);
  const send = (attachmentIds: number[]) =>
    user.json(path, "POST", {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content: "Which pages can be read?" }],
      forwardedProps: { attachmentIds },
    });
  const draft = (pages: number, marked: number[], size?: number) =>
    uploadAgentDraft(
      user,
      threadId,
      samplePdf(pages, marked, size),
      "参考材料.pdf",
      "application/pdf",
    );
  async function start() {
    await harness.startWorkers(
      parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
      { enableExports: false, enableImports: false },
    );
  }
  const status = async (attachmentIds: number[]) =>
    (await user.json(base + "/status", "POST", { attachmentIds })).json() as Promise<
      { probeStatus: string }[]
    >;
  const ready = (ids: number[]) =>
    waitForCondition(async () => {
      const probes = schema.agentAttachmentProbes;
      const rows = await harness.db
        .select({ status: probes.status })
        .from(probes)
        .where(inArray(probes.fileId, ids));
      return (
        rows.length === ids.length &&
        rows.every((item) => ["passed", "rejected"].includes(item.status))
      );
    }, 15_000);
  return { harness, adapter, inputs, user, threadId, base, send, draft, start, status, ready };
});

it("blocks uninspected PDFs and produces page references without copying the extracted text into history", async ({
  chat: { draft, start, ready, send, adapter, user, threadId, harness },
}) => {
  const file = await draft(3, [1, 3]);
  expect(await (await file.confirm()).json()).toMatchObject({
    fileStatus: "ready",
    probeStatus: "pending",
    canSend: false,
    reasonCode: "PROBE_PENDING",
  });
  const denied = await send([file.fileId]);
  expect(denied.status).toBe(409);
  expect(await denied.json()).toMatchObject({
    invalidAttachments: [{ fileId: file.fileId, code: "PROBE_PENDING" }],
  });
  await start();
  await ready([file.fileId]);
  expect(await (await file.status()).json()).toMatchObject({
    probeStatus: "passed",
    canSend: true,
    processingMode: "pdfText",
    facts: { kind: "pdf", pages: 3, textPages: [1, 3] },
  });
  let delivered;
  adapter.setResponses([
    ({ request }) => {
      delivered = request.messages.at(-1)?.content;
      return { text: "Please check pages 1 and 3." };
    },
  ]);
  const stream = await (await send([file.fileId])).text();
  expect(stream).toContain("RUN_FINISHED");
  expect(delivered).toContain('"page":3,"text":"中文测试3"');
  expect(delivered).toContain('"pagesWithoutText":[2]');
  const history = await (await user.request(path + "?threadId=" + threadId)).text();
  expect(history).toContain("参考材料.pdf");
  expect(
    JSON.stringify([history, stream, await harness.db.select().from(schema.agentAttachmentProbes)]),
  ).not.toContain("中文测试");
});

it("uses one inspection per existing PDF and recalculates scan eligibility when the model changes", async ({
  chat: { harness, inputs, user, base, start, ready, status, send },
}) => {
  const fileId = await uploadAttachment(user, samplePdf(2, []), "scan.pdf", {
    mimeType: "application/pdf",
    bizType: "standalone",
  });
  const list = async () => (await user.request(base + "/candidates")).json();
  expect(await list()).toMatchObject({
    items: [{ fileId, probeStatus: "missing", canSend: false }],
  });
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
  const check = () => user.json(base + "/candidates/check", "POST", { attachmentIds: [fileId] });
  expect((await Promise.all([check(), check()])).map((r) => r.status)).toEqual([202, 202]);
  await start();
  await ready([fileId]);
  expect(await status([fileId])).toMatchObject([
    {
      probeStatus: "passed",
      canSend: false,
      reasonCode: "NO_TEXT_LAYER",
      facts: { pages: 2, textPages: [] },
    },
  ]);
  const rejected = await send([fileId]);
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({
    invalidAttachments: [{ fileId, code: "NO_TEXT_LAYER" }],
  });
  inputs.pdf = { transport: "inline" };
  expect(await list()).toMatchObject({
    items: [{ canSend: true, processingMode: "pdfInline", facts: { pages: 2 } }],
  });
  expect(await (await check()).json()).toMatchObject([{ probeStatus: "passed", canSend: true }]);
  expect(await harness.db.select().from(schema.agentAttachmentProbes)).toMatchObject([
    { attempt: 1 },
  ]);
});

it("uses PDF pages through 100 and 4 MiB, text through page 500 and rejects larger sources before chat", async ({
  chat: { draft, inputs, start, ready, status, send, adapter },
}) => {
  inputs.pdf = { transport: "inline" };
  const drafts = [
    await draft(100, [], 4 * 1024 * 1024),
    await draft(101, [101]),
    await draft(500, [499]),
    await draft(501, [1]),
    await draft(1, [1], 4 * 1024 * 1024 + 1),
  ];
  for (const file of drafts) expect((await file.confirm()).status).toBe(200);
  const ids = drafts.map((f) => f.fileId);
  await start();
  await ready(ids);
  expect(await status(ids)).toMatchObject([
    { canSend: true, processingMode: "pdfInline", facts: { pages: 100, textPages: [] } },
    { canSend: true, processingMode: "pdfText", facts: { pages: 101, textPages: [101] } },
    { canSend: true, processingMode: "pdfText", facts: { pages: 500, textPages: [499] } },
    { canSend: false, probeStatus: "rejected", reasonCode: "PAGE_LIMIT" },
    { canSend: true, processingMode: "pdfText", facts: { pages: 1, textPages: [1] } },
  ]);
  const rejected = await send(ids);
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({
    invalidAttachments: [{ fileId: ids[3], code: "PAGE_LIMIT" }],
  });
  let content;
  adapter.setResponses([
    ({ request }) => {
      content = request.messages.at(-1)?.content;
      return { text: "Scan received" };
    },
  ]);
  const stream = await (await send([ids[0]!])).text();
  expect(stream).toContain("Scan received");
  expect(stream).not.toContain("JVBERi");
  expect(content).toMatchObject([
    { type: "text", content: expect.stringContaining("100") },
    {
      type: "document",
      source: {
        type: "data",
        mimeType: "application/pdf",
        value: expect.stringMatching(/^JVBERi/),
      },
      metadata: { filename: "attachment.pdf" },
    },
  ]);
});

it("defers the PDF probe until the scanner releases the File, including the exact 20 MiB limit", async ({
  rustfs,
  onTestFinished,
}) => {
  const harness = await createApiTestHarness({
    seed: true,
    agent: { adapter: fakeText() },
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
  const limit = 20 * 1024 * 1024;
  const presign = await user.json(agentAttachmentPath(thread) + "/presign-upload", "POST", {
    fileName: "over.pdf",
    mimeType: "application/pdf",
    sizeBytes: limit + 1,
  });
  expect(presign.status).toBe(400);
  const file = await uploadAgentDraft(
    user,
    thread,
    samplePdf(1, [1], limit),
    "limit.pdf",
    "application/pdf",
  );
  const broken = await uploadAgentDraft(
    user,
    thread,
    Buffer.from("%PDF-1.4\ninvalid PDF\n%%EOF"),
    "broken.pdf",
    "application/pdf",
  );
  for (const draft of [file, broken])
    expect(await (await draft.confirm()).json()).toMatchObject({
      fileStatus: "pending_scan",
      canSend: false,
      reasonCode: "SCAN_PENDING",
    });
  expect(await harness.db.$count(schema.agentAttachmentProbes)).toBe(0);
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
    { enableExports: false, enableImports: false },
  );
  await waitForCondition(async () => {
    const jobs = await harness.db.select().from(schema.agentAttachmentProbes);
    return jobs.length === 2 && jobs.every((row) => ["passed", "rejected"].includes(row.status));
  }, 20_000);
  expect(await (await file.status()).json()).toMatchObject({
    fileStatus: "ready",
    probeStatus: "passed",
    canSend: true,
    processingMode: "pdfText",
  });
  expect(await (await broken.status()).json()).toMatchObject({
    fileStatus: "ready",
    probeStatus: "rejected",
    canSend: false,
    reasonCode: "INVALID_DOCUMENT",
  });
});

it("retries an interrupted PDF check on the same original without triggering delivery", async ({
  chat: { draft, harness, start, ready },
}) => {
  const file = await draft(2, [1]);
  await file.confirm();
  const outage = vi
    .spyOn(harness.objectStorage, "readObject")
    .mockRejectedValueOnce(new Error("Read interrupted"));
  try {
    await start();
    await waitForCondition(
      async () =>
        (await harness.db.select().from(schema.agentAttachmentProbes))[0]?.status === "failed",
      10_000,
    );
    expect(await (await file.status()).json()).toMatchObject({
      reasonCode: "PROBE_FAILED",
      canSend: false,
    });
  } finally {
    outage.mockRestore();
  }
  expect((await file.confirm()).status).toBe(200);
  await ready([file.fileId]);
  expect(await harness.db.select().from(schema.agentAttachmentProbes)).toMatchObject([
    { fileId: file.fileId, status: "passed", attempt: 2 },
  ]);
  expect(await harness.db.$count(schema.sysFiles)).toBe(1);
  expect(await harness.db.$count(schema.agentMessages)).toBe(0);
});

it("sends only the missing pages as indexed WebP images, preserving text and keeping pixels out of history", async ({
  chat: { draft, inputs, start, ready, status, send, adapter, user, threadId },
}) => {
  inputs.image = "data";
  const mixed = await draft(4, [1, 3]);
  const text = await draft(1, [1]);
  for (const file of [mixed, text]) await file.confirm();
  const ids = [mixed.fileId, text.fileId];
  await start();
  await ready(ids);
  expect(await status(ids)).toMatchObject([
    { canSend: true, processingMode: "pdfImages" },
    { canSend: true, processingMode: "pdfText" },
  ]);
  let delivered;
  adapter.setResponses([
    ({ request }) => {
      delivered = request.messages.at(-1)?.content;
      return { text: "See page 2." };
    },
  ]);
  const stream = await (await send(ids)).text();
  expect(stream).toContain("RUN_FINISHED");
  const image = {
    type: "image",
    source: { type: "data", mimeType: "image/webp", value: expect.stringMatching(/^UklGR/) },
  };
  expect(delivered).toMatchObject([
    {
      type: "text",
      content: expect.stringMatching(
        /中文测试1[\s\S]*中文测试3[\s\S]*"page":2,"source":"pageImage"/,
      ),
    },
    image,
    { type: "text", content: expect.stringContaining('"page":4,"source":"pageImage"') },
    image,
    { type: "text", content: expect.stringContaining("中文测试1") },
  ]);
  const history = await (await user.request(path + "?threadId=" + threadId)).text();
  expect(history + stream).not.toMatch(/UklGR|中文测试|pageImage/);
});

it("reuses distinct private derivatives per scanned page and retires all pages on the last unlink", async ({
  chat: { draft, inputs, start, ready, status, send, adapter, harness, user, threadId },
}) => {
  inputs.image = "url";
  const { fileId, confirm } = await draft(2, []);
  await confirm();
  await start();
  await ready([fileId]);
  expect(await status([fileId])).toMatchObject([{ canSend: true, processingMode: "pdfImages" }]);
  const links: string[] = [];
  adapter.setResponses(
    [1, 2].map(() => ({ request }) => {
      const content = request.messages.at(-1)?.content;
      if (Array.isArray(content))
        for (const part of content) {
          if (part.type === "image" && part.source.type === "url") links.push(part.source.value);
        }
      return { text: "Scan received" };
    }),
  );
  const copies = schema.agentAttachmentDerivatives;
  for (let i = 0; i < 2; i++) {
    const response = await (await send([fileId])).text();
    expect(response).toContain("RUN_FINISHED");
    expect(response).not.toMatch(/agent-derivatives|X-Amz-Signature/);
    expect(await harness.db.$count(copies)).toBe(2);
  }
  expect(links).toHaveLength(4);
  const paths = links.map((link) => new URL(link).pathname);
  expect(paths[0]).not.toBe(paths[1]);
  expect(paths.slice(2)).toEqual(paths.slice(0, 2));
  const rows = await harness.db.select().from(copies).orderBy(copies.pageNumber);
  for (const [index, row] of rows.entries()) {
    expect(row).toMatchObject({ fileId, pageNumber: index + 1, purpose: "model", status: "ready" });
    expect(paths[index]).toContain(row.objectKey);
    const response = await fetch(links[index]!);
    expect(response.headers.get("content-type")).toContain("image/webp");
    expect((await response.arrayBuffer()).byteLength).toBe(row.sizeBytes);
  }
  expect((await user.json("/api/agents/copilot/threads/" + threadId, "DELETE")).status).toBe(200);
  expect((await harness.db.select().from(copies)).map((row) => row.status)).toEqual([
    "pending_cleanup",
    "pending_cleanup",
  ]);
});
