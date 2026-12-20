import { randomUUID } from "node:crypto";

import { fakeText, type FakeResponseStep } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, PERMISSIONS } from "@tenson/shared";
import { and, eq } from "drizzle-orm";
import { createParser } from "eventsource-parser";
import ExcelJS from "exceljs";
import { zipSync } from "fflate";
import { expect, vi } from "vitest";
import { z } from "zod";

import { parseWorkerEnv } from "../../../src/env";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import { uploadAgentDraft } from "../../support/agent-attachments";
import { agentTurn } from "../../support/agent-turn";
import { attachmentTest } from "../../support/attachments";
import { createAttachmentParticipantFactory } from "../../support/file-upload";
import { createApiTestHarness, type TestSession } from "../../support/harness";

const path = "/api/agents/copilot/chat";
const it = attachmentTest.extend("chat", async ({ rustfs }, { onCleanup }) => {
  const adapter = fakeText();
  const harness = await createApiTestHarness({
    seed: true,
    objectStorage: createS3ObjectStorageClient(rustfs.config),
    agent: { adapter, sampleRate: 0 },
  });
  onCleanup(harness.dispose);
  const user = await harness.signIn("admin", "Admin123!");
  const threadId = randomUUID();
  async function upload(content: string | Uint8Array, filename: string, mime: string) {
    const file = await uploadAgentDraft(user, threadId, content, filename, mime);
    expect((await file.confirm()).status).toBe(200);
    return file.fileId;
  }
  function send(attachmentIds?: number[], content = "Check sources") {
    return user.json(path, "POST", {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content }],
      forwardedProps: { attachmentIds },
    });
  }
  return { harness, user, adapter, threadId, upload, send };
});

it("keeps quoted CSV cells and line coordinates while sending text, code and JSON as untrusted data", async ({
  chat: { adapter, upload, send, harness, threadId },
}) => {
  const ids = [
    await upload(
      'sku,note\n0008,"two\nlines CSV-NOTE-ONLY"\n0009,"""quoted"""',
      "data.csv",
      "text/csv",
    ),
    await upload('{"key":"JSON-DATA"}', "values.json", "application/json"),
    await upload("console.log('JS-DATA')", "demo.js", "text/javascript"),
    await upload("TRACE-1\nTRACE-2", "system.log", "text/plain"),
  ];
  let delivered = "";
  adapter.setResponses([
    ({ request }) => {
      delivered = JSON.stringify(request.messages);
      return { text: "Read" };
    },
  ]);
  const result = await send(ids);
  expect(result.status).toBe(200);
  const stream = await result.text();
  expect(stream).toContain("RUN_FINISHED");
  for (const expected of [
    "0008",
    "two",
    "lines CSV-NOTE-ONLY",
    "quoted",
    "JSON-DATA",
    "JS-DATA",
    "TRACE-2",
    "line",
    "row",
  ])
    expect(delivered).toContain(expected);
  const [snapshot] = await harness.db
    .select()
    .from(schema.agentMessages)
    .where(eq(schema.agentMessages.threadId, threadId));
  // A numeric SKU can occur in an SSE timestamp. Track the unique note in that same row.
  expect(JSON.stringify([snapshot?.value, stream])).not.toMatch(
    /CSV-NOTE-ONLY|JSON-DATA|JS-DATA|TRACE-2/,
  );
});

const wordMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const excelMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
function docx(paragraphs: string, extra: Record<string, Uint8Array> = {}) {
  return zipSync(
    {
      "[Content_Types].xml": Buffer.from(
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="${wordMime}.main+xml"/></Types>`,
      ),
      "word/document.xml": Buffer.from(
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
      ),
      "word/_rels/document.xml.rels": Buffer.from("https://external.invalid/PRIVATE"),
      ...extra,
    },
    { level: 1 },
  );
}

it("reads all XLSX sheets, preserves physical rows and joins DOCX runs without formulas or links", async ({
  chat: { adapter, upload, send },
}) => {
  const workbook = new ExcelJS.Workbook();
  for (const name of ["成本", "报价"]) {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow(["编号", "净价", "备注"]);
    sheet.getRow(8).values = [
      "0008",
      { formula: "9999+1", result: 42 },
      { text: "说明", hyperlink: "https://external.invalid/PRIVATE" },
    ];
  }
  const ids = [
    await upload(new Uint8Array(await workbook.xlsx.writeBuffer()), "data.xlsx", excelMime),
    await upload(
      docx(
        "<w:p><w:r><w:t>报价</w:t></w:r><w:r><w:t>说明</w:t></w:r></w:p><w:p><w:r><w:t>Clause-B</w:t></w:r></w:p>",
      ),
      "terms.docx",
      wordMime,
    ),
  ];
  let material = "";
  adapter.setResponses([
    ({ request }) => {
      material = z.string().parse(request.messages.at(-1)?.content);
      return { text: "Read" };
    },
  ]);
  expect(await (await send(ids)).text()).toContain("RUN_FINISHED");
  for (const expected of ["成本", "报价", "0008", "42", "报价说明", "paragraph", "Clause-B"])
    expect(material).toContain(expected);
  expect(material).not.toMatch(/9999|external.invalid|PRIVATE/);
});

it("checks every cell and the full decoded source before committing any document", async ({
  chat: { adapter, upload, send, harness },
}) => {
  const cell = await upload(
    "sku\n" + "A\n".repeat(600) + " ".repeat(2001),
    "large.csv",
    "text/csv",
  );
  const text = await upload("b".repeat(10_000_001), "huge.txt", "text/plain");
  const invalid = await send([cell, text]);
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toMatchObject({
    invalidAttachments: [
      { fileId: cell, code: "CELL_LIMIT" },
      { fileId: text, code: "CHARACTER_LIMIT" },
    ],
  });
  expect(await harness.db.$count(schema.agentRuns)).toBe(0);
  expect(await harness.db.$count(schema.sysAttachments)).toBe(0);
  expect(adapter.state.callCount).toBe(0);
});

it("reveals only a directory and five samples, then projects both reads once and persists positions only", async ({
  chat: { adapter, upload, send, threadId, harness, user },
}) => {
  const book = new ExcelJS.Workbook();
  for (const name of ["华北", "华东"]) {
    const sheet = book.addWorksheet(name);
    sheet.addRow(["编号", "涨幅", "备注"]);
    for (let i = 2; i <= 125; i++) {
      sheet.addRow([
        i === 113 && name === "华东" ? "OUTSIDE-SAMPLE" : `item-${i}`,
        i === 113 ? 17 : 9,
        i === 113 ? "SENSITIVE 13812348888" : "x".repeat(100),
      ]);
    }
  }
  const fileId = await upload(
    new Uint8Array(await book.xlsx.writeBuffer()),
    "quotes.xlsx",
    excelMime,
  );
  const requests: string[] = [];
  const names: string[][] = [];
  const outputs: string[][] = [];
  adapter.setResponses(
    [0, 1, 2].map((step) => ({ request }) => {
      requests.push(JSON.stringify(request.messages));
      names.push(request.tools?.map((tool) => tool.name) ?? []);
      outputs.push(
        request.messages
          .filter((row) => row.role === "tool")
          .map((row) => z.string().parse(row.content)),
      );
      if (step === 0)
        return {
          toolCalls: [{ id: "tc_1", name: "readAttachment", input: { fileId, view: "sheets" } }],
        };
      if (step === 1)
        return {
          toolCalls: [
            {
              id: "tc_2",
              name: "readAttachment",
              input: {
                fileId,
                sheet: "华东",
                columns: ["编号", "备注"],
                filters: [{ column: "涨幅", op: "gt", value: 10 }],
              },
            },
          ],
        };
      return { text: "已核对" };
    }),
  );
  const reply = await send([fileId]);
  const stream = await reply.text();
  expect(stream).toContain("RUN_FINISHED");
  expect(names[0]).toEqual(expect.arrayContaining(["readAttachment", "listAttachments"]));
  expect(requests[0]).toContain("华北");
  expect(requests[0]).toContain("华东");
  expect(requests[0]).toContain("125");
  expect(requests[0]).toContain("涨幅");
  expect(requests[0]?.match(/item-/g)).toHaveLength(5);
  expect(requests[0]).not.toMatch(/OUTSIDE-SAMPLE|SENSITIVE/);
  expect(outputs[1]).toHaveLength(1);
  expect(outputs[1]![0]).toContain("华东");
  expect(outputs[2]).toHaveLength(2);
  expect(outputs[2]![0]).toBe(outputs[1]![0]);
  expect(outputs[2]![1]).toContain("OUTSIDE-SAMPLE");
  expect(outputs[2]![1]).toContain("138****8888");
  expect(outputs[2]![1]).toContain("113");
  expect(requests[2]?.match(/OUTSIDE-SAMPLE/g)).toHaveLength(1);
  expect(requests.join("")).not.toContain("13812348888");
  const [stored] = await harness.db
    .select()
    .from(schema.agentMessages)
    .where(eq(schema.agentMessages.threadId, threadId));
  const replay = await (await user.request(`${path}?threadId=${threadId}`)).text();
  expect(JSON.stringify([stored?.value, replay, stream])).not.toMatch(
    /OUTSIDE-SAMPLE|SENSITIVE|item-2/,
  );
  expect(replay).toContain("113");
});

it("folds the third previous turn and finds a submitted document even after ordinary chat compaction", async ({
  chat: { adapter, upload, send, user, threadId },
}) => {
  const fileId = await upload("ARCHIVE-SOURCE", "original.txt", "text/plain");
  const steps: string[] = [];
  const record: FakeResponseStep = ({ request }) => {
    steps.push(JSON.stringify(request.messages));
    return { text: "done" };
  };
  adapter.setResponses([
    record,
    record,
    record,
    record,
    ({ request }) => {
      steps.push(JSON.stringify(request.messages));
      // A long answer exercises ordinary history compaction without the
      // fake memory extractor also replaying that text as a preference.
      return { text: "old".repeat(24_000) };
    },
    {
      text: JSON.stringify({
        goals: ["Find the archive"],
        constraints: [],
        decisions: [],
        openQuestions: [],
      }),
    },
    ({ request }) => {
      steps.push(JSON.stringify(request.messages));
      return {
        toolCalls: [{ id: "find-archive", name: "listAttachments", input: { position: 1 } }],
      };
    },
    ({ request }) => {
      steps.push(JSON.stringify(request.messages));
      return {
        toolCalls: [{ id: "read-archive", name: "readAttachment", input: { fileId, position: 1 } }],
      };
    },
    record,
  ]);
  expect(await (await send([fileId])).text()).toContain("RUN_FINISHED");
  for (const prompt of ["one", "two", "three", "details", "find the earlier source"]) {
    expect(await (await send(undefined, prompt)).text()).toContain("RUN_FINISHED");
  }
  for (const step of steps.slice(0, 3)) expect(step).toContain("ARCHIVE-SOURCE");
  expect(steps[3]).toContain("original.txt");
  expect(steps[3]).not.toContain("ARCHIVE-SOURCE");
  expect(steps[5]).toContain("Find the archive");
  expect(steps[5]).not.toContain("original.txt");
  expect(steps[6]).toContain("original.txt");
  expect(steps[7]).toContain("ARCHIVE-SOURCE");
  const replay = await (await user.request(`${path}?threadId=${threadId}`)).text();
  expect(replay).toContain("original.txt");
  expect(replay).not.toContain("ARCHIVE-SOURCE");
});

it("paginates a long paragraph and enforces the Agent Run limit without evicting the earlier reads", async ({
  chat: { adapter, upload, send },
}) => {
  const fileId = await upload(
    docx(
      `<w:p><w:r><w:t>${"文".repeat(14_000)}</w:t></w:r></w:p><w:p><w:r><w:t>CLAUSE-84${"Q".repeat(20_000)}</w:t></w:r></w:p>`,
    ),
    "long.docx",
    wordMime,
  );
  const seen: string[][] = [];
  adapter.setResponses(
    [0, 1, 2, 3].map((step) => ({ request }) => {
      seen.push(
        request.messages
          .filter((item) => item.role === "tool")
          .map((item) => z.string().parse(item.content)),
      );
      if (step === 3) return { text: "done" };
      return {
        toolCalls: [
          {
            id: "page-" + step,
            name: "readAttachment",
            input: { fileId, keyword: "CLAUSE-84", position: 2, offset: step * 8000 },
          },
        ],
      };
    }),
  );
  expect(await (await send([fileId])).text()).toContain("RUN_FINISHED");
  expect(seen[1]?.[0]).toContain("CLAUSE-84");
  expect(seen[1]?.[0]).toContain('"offset":8000');
  expect(seen[2]?.[1]).toContain('"offset":16000');
  expect(seen[3]?.slice(0, 2)).toEqual(seen[2]);
  expect(seen[3]?.[2]).toContain('"status":"limit"');
  expect(seen[3]?.join("").match(/Q/g)?.length).toBeLessThanOrEqual(16_000);
  adapter.setResponses([
    ({ request }) => {
      seen.push(request.messages.map((row) => z.string().parse(row.content)));
      return { text: "again" };
    },
  ]);
  await (await send()).text();
  expect(seen[4]?.join("")).not.toMatch(/CLAUSE-84|QQQQQ/);
});

it("uses a directory when inline text overflows and rejects only an oversized current model input before commit", async ({
  chat: { adapter, upload, send, harness },
}) => {
  const one = await upload("A".repeat(11_960), "a.txt", "text/plain");
  const two = await upload("FIRST-LINE\n" + "B".repeat(3_000), "b.txt", "text/plain");
  const excessive = await send([one, two], "question".repeat(10_000));
  expect(excessive.status).toBe(400);
  expect(await excessive.json()).toMatchObject({ reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
  expect(await harness.db.$count(schema.agentRuns)).toBe(0);
  expect(await harness.db.$count(schema.agentAttachmentDrafts)).toBe(2);
  let requestText = "";
  adapter.setResponses([
    ({ request }) => {
      requestText = z.string().parse(request.messages.at(-1)?.content);
      return { text: "ok" };
    },
  ]);
  expect(await (await send([one, two])).text()).toContain("RUN_FINISHED");
  expect(requestText).toContain("a.txt");
  expect(requestText).toContain("b.txt");
  expect(requestText).toContain("FIRST-LINE");
  expect(requestText).not.toContain("AAAAAA");
  expect(requestText).toContain("complete");
});

async function resume(user: TestSession, threadId: string, payload: unknown) {
  const history = (await (await user.request(`${path}?threadId=${threadId}`)).json()) as {
    interrupts: { pending: { id: string }[] };
  };
  expect(history.interrupts.pending).toHaveLength(1);
  const interruptId = history.interrupts.pending[0]!.id;
  return user.json(
    path,
    "POST",
    {
      ...agentTurn(threadId, randomUUID()),
      messages: [],
      resume: [{ interruptId, status: "resolved", payload }],
    },
    { "Idempotency-Key": randomUUID() },
  );
}

it("re-reads a previous lookup on form resolution and performs no document or model read after an approved write", async ({
  chat: { adapter, upload, send, user, threadId, harness },
  onTestFinished,
}) => {
  const reads = vi.spyOn(harness.objectStorage, "readObject");
  onTestFinished(() => reads.mockRestore());
  const target = await harness.createUser({
    name: "Zhang",
    username: "zhang",
    email: "zhang@example.com",
    password: "Password123!",
    deptId: harness.seeded!.rootDepartment.id,
  });
  const fileId = await upload("Other\n".repeat(2200) + "VERIFY-STATUS", "status.log", "text/plain");
  const requests: string[] = [];
  adapter.setResponses([
    { toolCalls: [{ name: "readAttachment", input: { fileId, position: 2201 } }] },
    ({ request }) => {
      requests.push(JSON.stringify(request.messages));
      return { toolCalls: [{ name: "requestUserStatus", input: { name: "Zhang" } }] };
    },
    ({ request }) => {
      requests.push(JSON.stringify(request.messages));
      return {
        toolCalls: [
          {
            name: "updateUserStatus",
            input: { id: target.id, username: "zhang", banned: true, banReason: "Review" },
          },
        ],
      };
    },
  ]);
  expect(await (await send([fileId])).text()).toContain("userStatusScope");
  const interrupted = reads.mock.calls.length;
  const form = await resume(user, threadId, { id: target.id, banned: true });
  expect(await form.text()).toContain("tool-approval");
  expect(reads.mock.calls.length).toBeGreaterThan(interrupted);
  expect(requests).toHaveLength(2);
  for (const request of requests) expect(request.match(/VERIFY-STATUS/g)).toHaveLength(1);
  const before = reads.mock.calls.length;
  const approval = await resume(user, threadId, { approved: true, payload: {} });
  expect(await approval.text()).toContain("RUN_FINISHED");
  expect(adapter.state.callCount).toBe(3);
  expect(reads).toHaveBeenCalledTimes(before);
  const [row] = await harness.db
    .select()
    .from(schema.sysUsers)
    .where(eq(schema.sysUsers.id, target.id));
  expect(row?.banned).toBe(true);
});

it("withdraws old excerpts and tool availability when download Permission changes during an interruption", async ({
  chat: { adapter, user, threadId, harness },
}) => {
  const participant = createAttachmentParticipantFactory(harness, user);
  const { session, roleId } = await participant(
    "reader",
    [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS, PERMISSIONS.SYSTEM_USER_UPDATE],
    "ALL",
  );
  const draft = await uploadAgentDraft(
    session,
    threadId,
    "Other\n".repeat(2200) + "READ-BEFORE-REVOCATION",
    "private-log.txt",
  );
  expect((await draft.confirm()).status).toBe(200);
  const names: string[][] = [];
  const received: string[] = [];
  adapter.setResponses([
    { toolCalls: [{ name: "readAttachment", input: { fileId: draft.fileId, position: 2201 } }] },
    ({ request }) => {
      received.push(JSON.stringify(request.messages));
      return { toolCalls: [{ name: "requestUserStatus", input: { name: "reader" } }] };
    },
    ({ request }) => {
      received.push(JSON.stringify(request.messages));
      names.push(request.tools?.map((tool) => tool.name) ?? []);
      return { text: "Access changed" };
    },
  ]);
  const prompt = {
    ...agentTurn(threadId, randomUUID()),
    messages: [{ id: randomUUID(), role: "user", content: "Check the record" }],
    forwardedProps: { attachmentIds: [draft.fileId] },
  };
  expect(await (await session.json(path, "POST", prompt)).text()).toContain("userStatusScope");
  expect(received[0]).toContain("READ-BEFORE-REVOCATION");
  expect(
    (
      await user.json(`/api/roles/${roleId}`, "PATCH", {
        permissionCodes: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_USER_UPDATE],
      })
    ).status,
  ).toBe(200);
  const [actor] = await harness.db
    .select()
    .from(schema.sysUsers)
    .where(eq(schema.sysUsers.username, "reader"));
  const resolved = await resume(session, threadId, { id: actor!.id, banned: false });
  expect(await resolved.text()).toContain("Access changed");
  expect(received[1]).not.toMatch(/READ-BEFORE-REVOCATION|private-log|fileId/);
  expect(names[0]).not.toContain("readAttachment");
  expect(names[0]).not.toContain("listAttachments");
  const replay = await (await session.request(`${path}?threadId=${threadId}`)).text();
  expect(replay).not.toMatch(/READ-BEFORE-REVOCATION|private-log|fileId/);
  expect(replay).toContain("unavailable");
});

it("counts discarded archive entries and actual expansion before reading DOCX paragraphs", async ({
  chat: { adapter, upload, send, harness },
}) => {
  const p = "<w:p><w:r><w:t>Bounded</w:t></w:r></w:p>";
  const entries = Object.fromEntries(
    Array.from({ length: 497 }, (_, i) => [`media/${i}`, Buffer.from("x")]),
  );
  const ok = await upload(docx(p, entries), "allowed.docx", wordMime);
  const tooMany = await upload(
    docx(p, { ...entries, "media/extra": Buffer.from("x") }),
    "entries.docx",
    wordMime,
  );
  const tooLarge = await upload(
    docx(p, { "media/padded": new Uint8Array(50 * 1024 * 1024) }),
    "size.docx",
    wordMime,
  );
  const response = await send([ok, tooMany, tooLarge]);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    invalidAttachments: [
      { fileId: tooMany, code: "ARCHIVE_ENTRY_LIMIT" },
      { fileId: tooLarge, code: "ARCHIVE_SIZE_LIMIT" },
    ],
  });
  expect(await harness.db.$count(schema.agentRuns)).toBe(0);
  expect(adapter.state.callCount).toBe(0);
});

it("folds whole turns from the oldest material first under the 12,000 character limit", async ({
  chat: { adapter, upload, send, harness },
  onTestFinished,
}) => {
  const queries = vi.spyOn(harness.pool, "query");
  onTestFinished(() => queries.mockRestore());
  const inputs: string[] = [];
  const capture: FakeResponseStep = ({ request }) => {
    inputs.push(JSON.stringify(request.messages));
    return { text: "checked" };
  };
  adapter.setResponses([capture, capture, capture, capture, capture]);
  for (const [name, size] of [
    ["FIRST", 4800],
    ["SECOND", 4800],
    ["THIRD", 4800],
    ["LATEST", 9200],
  ] as const) {
    const id = await upload(name + "-EXCERPT" + "x".repeat(size), name + ".txt", "text/plain");
    expect(await (await send([id])).text()).toContain("RUN_FINISHED");
  }
  expect(inputs[1]).toContain("FIRST-EXCERPT");
  expect(inputs[2]).toContain("FIRST.txt");
  expect(inputs[2]).not.toContain("FIRST-EXCERPT");
  for (const marker of ["SECOND-EXCERPT", "THIRD-EXCERPT"]) expect(inputs[2]).toContain(marker);
  for (const marker of ["FIRST", "SECOND", "THIRD"]) {
    expect(inputs[3]).toContain(marker + ".txt");
    expect(inputs[3]).not.toContain(marker + "-EXCERPT");
  }
  expect(inputs[3]).toContain("LATEST-EXCERPT");
  expect(await (await send()).text()).toContain("RUN_FINISHED");
  expect(inputs[4]).toContain("LATEST-EXCERPT");
  expect(inputs[4]).not.toContain("THIRD-EXCERPT");
  expect(
    queries.mock.calls.some(([statement]) =>
      JSON.stringify(statement).includes("agent_attachment_probes"),
    ),
  ).toBe(false);
});

it("masks a model's cross-chunk quotation before streaming and saving it", async ({
  chat: { adapter, upload, send, user, threadId },
}) => {
  const fileId = await upload("name,contact\nZhang,13812348888", "contact.csv", "text/csv");
  let input = "";
  adapter.setResponses([
    ({ request }) => {
      input = JSON.stringify(request.messages);
      return { text: "quoted ".repeat(8) + "Tel 13812348888 " + "context ".repeat(18) };
    },
  ]);
  const stream = await (await send([fileId])).text();
  expect(input).toContain("138****8888");
  let text = "";
  createParser({
    onEvent({ data }) {
      text += (JSON.parse(data) as { delta?: string }).delta ?? "";
    },
  }).feed(stream);
  const replay = await (await user.request(`${path}?threadId=${threadId}`)).text();
  expect(text).toContain("Tel 138****8888");
  expect(replay).toContain("Tel 138****8888");
  expect(stream + input + text + replay).not.toContain("13812348888");
});

it("exposes no document tools without references and refuses a File submitted in another thread", async ({
  chat: { adapter, upload, send, user, harness },
}) => {
  await harness.startWorkers(
    parseWorkerEnv({ DATABASE_URL: harness.databaseUrl, REDIS_URL: harness.redisUri }),
  );
  const first = await upload("PRIVATE-OTHER-THREAD", "foreign.txt", "text/plain");
  const requests: string[] = [];
  const names: string[][] = [];
  const capture: FakeResponseStep = ({ request }) => {
    requests.push(JSON.stringify(request.messages));
    names.push(request.tools?.map((tool) => tool.name) ?? []);
    return { text: "done" };
  };
  adapter.setResponses([
    capture,
    capture,
    { toolCalls: [{ name: "readAttachment", input: { fileId: first } }] },
    capture,
  ]);
  expect(await (await send()).text()).toContain("RUN_FINISHED");
  expect(names[0]).not.toContain("readAttachment");
  expect(names[0]).not.toContain("listAttachments");
  expect(await (await send([first])).text()).toContain("RUN_FINISHED");
  expect(requests[1]).toContain("PRIVATE-OTHER-THREAD");
  const other = randomUUID();
  const draft = await uploadAgentDraft(user, other, "LOCAL-ONLY", "local.txt");
  expect((await draft.confirm()).status).toBe(200);
  const stream = await (
    await user.json(path, "POST", {
      ...agentTurn(other, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content: "Ask about a file" }],
      forwardedProps: { attachmentIds: [draft.fileId] },
    })
  ).text();
  expect(stream).toContain("RUN_FINISHED");
  expect(requests[2]).toContain("unavailable");
  expect(requests[2]).toContain("LOCAL-ONLY");
  expect(stream + requests[2]).not.toMatch(/PRIVATE-OTHER-THREAD|foreign.txt/);
  const logs = schema.sysAuditLogs;
  const denied = () =>
    harness.db
      .select({ payload: logs.payload })
      .from(logs)
      .where(and(eq(logs.action, "agent:attachment:read"), eq(logs.statusCode, 403)));
  await expect.poll(denied).toHaveLength(1);
  const audit = JSON.stringify(await denied());
  expect(audit).toContain(other);
  expect(audit).not.toMatch(/PRIVATE-OTHER-THREAD|foreign.txt|local.txt|LOCAL-ONLY/);
});

it("drops the first read and refuses a second one after in-run revocation", async ({
  chat: { adapter, user, threadId, harness },
}) => {
  const participant = createAttachmentParticipantFactory(harness, user);
  const { session, roleId } = await participant(
    "reviewer",
    [...AGENT_ATTACHMENT_UPLOAD_PERMISSIONS],
    "ALL",
  );
  const draft = await uploadAgentDraft(
    session,
    threadId,
    "Other\n".repeat(2200) + "PRIVATE-A\nPRIVATE-B",
    "private.csv",
    "text/csv",
  );
  expect((await draft.confirm()).status).toBe(200);
  const seen: string[] = [];
  let revoked: number | undefined;
  adapter.setResponses([
    {
      toolCalls: [
        {
          id: "tc_1",
          name: "readAttachment",
          input: { fileId: draft.fileId, position: 2201, end: 2201 },
        },
      ],
    },
    async ({ request }) => {
      seen.push(JSON.stringify(request.messages));
      revoked = (
        await user.json(`/api/roles/${roleId}`, "PATCH", {
          permissionCodes: [PERMISSIONS.AGENT_CHAT],
        })
      ).status;
      return {
        toolCalls: [
          {
            id: "tc_2",
            name: "readAttachment",
            input: { fileId: draft.fileId, position: 2202, end: 2202 },
          },
        ],
      };
    },
    ({ request }) => {
      seen.push(JSON.stringify([request.messages, request.tools?.map((tool) => tool.name)]));
      return { text: "Cannot access" };
    },
  ]);
  const stream = await (
    await session.json(path, "POST", {
      ...agentTurn(threadId, randomUUID()),
      messages: [{ id: randomUUID(), role: "user", content: "Check quote" }],
      forwardedProps: { attachmentIds: [draft.fileId] },
    })
  ).text();
  expect(stream).toContain("Cannot access");
  expect(revoked).toBe(200);
  expect(seen[0]).toContain("PRIVATE-A");
  expect(seen[1]).not.toMatch(/PRIVATE-A|PRIVATE-B|private.csv|fileId|listAttachments/);
  expect(seen[1]).toContain("unavailable");
});

for (const ending of ["cancel", "failure"] as const) {
  it(`discards in-run reads after ${ending} without losing the original User message`, async ({
    chat: { adapter, send, user, threadId, upload },
  }) => {
    const fileId = await upload(
      "Other\n".repeat(2200) + "EPHEMERAL-EXCERPT",
      "record.log",
      "text/plain",
    );
    const runId = randomUUID();
    const started = Promise.withResolvers<void>();
    const requests: string[] = [];
    adapter.setResponses([
      {
        toolCalls: [
          { id: "active-page", name: "readAttachment", input: { fileId, position: 2201 } },
        ],
      },
      async ({ request }) => {
        requests.push(JSON.stringify(request.messages));
        started.resolve();
        if (ending === "cancel") {
          await new Promise<void>((resolve) =>
            request.request!.signal!.addEventListener("abort", () => resolve(), { once: true }),
          );
          return { text: "not delivered" };
        }
        return { error: "failed" };
      },
      ({ request }) => {
        requests.push(JSON.stringify(request.messages));
        return { text: "next turn" };
      },
    ]);
    const original = await user.json(
      path,
      "POST",
      {
        ...agentTurn(threadId, runId),
        messages: [{ role: "user", id: randomUUID(), content: "Look up the last line" }],
        forwardedProps: { attachmentIds: [fileId] },
      },
      { "X-Agent-Delivery": "durable" },
    );
    expect(original.status).toBe(200);
    await started.promise;
    if (ending === "cancel")
      expect((await user.json(path + "?cancel=1", "POST", { threadId, runId })).status).toBe(204);
    const stream = await original.text();
    if (ending === "failure") expect(stream).toContain("RUN_ERROR");
    expect(stream).not.toMatch(/not delivered|EPHEMERAL-EXCERPT/);
    expect(requests[0]).toContain("EPHEMERAL-EXCERPT");
    expect(await (await send()).text()).toContain("RUN_FINISHED");
    const history = await (await user.request(`${path}?threadId=${threadId}`)).text();
    expect(history).toContain("record.log");
    expect(requests[1]).toContain("record.log");
    expect(history + requests[1]).not.toContain("EPHEMERAL-EXCERPT");
  });
}

it("shares the character budget among reads requested in one tool step", async ({
  chat: { adapter, send, upload },
}) => {
  const fileId = await upload(
    ["ALPHA", "BETA", "GAMMA"].map((tag) => tag + "X".repeat(9000)).join("\n"),
    "three.txt",
    "text/plain",
  );
  let results: string[] = [];
  adapter.setResponses([
    {
      toolCalls: [1, 2, 3].map((position) => ({
        id: "parallel-" + position,
        name: "readAttachment",
        input: { fileId, position, end: position },
      })),
    },
    ({ request }) => {
      results = request.messages
        .filter((item) => item.role === "tool")
        .map((item) => z.string().parse(item.content));
      return { text: "done" };
    },
  ]);
  expect(await (await send([fileId])).text()).toContain("RUN_FINISHED");
  expect(results).toHaveLength(3);
  expect(results.filter((result) => result.includes('"status":"read"'))).toHaveLength(2);
  expect(results.filter((result) => result.includes('"status":"limit"'))).toHaveLength(1);
  expect(results.join("").match(/X/g)?.length).toBeLessThanOrEqual(16000);
});
