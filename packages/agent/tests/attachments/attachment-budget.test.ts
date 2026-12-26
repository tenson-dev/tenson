import type { ModelMessage } from "@tanstack/ai";
import type { MessageAttachment } from "@tenson/shared";
import { expect, it } from "vitest";

import { documentTokens, projectDocuments } from "../../src/server/attachments/attachment-budget";

function file(fileId: number): MessageAttachment {
  return {
    fileId,
    filename: `file-${fileId}.txt`,
    mimeType: "text/plain",
    sizeBytes: 2000,
    kind: "text",
  };
}

function turn(id: string, files: MessageAttachment[]): ModelMessage {
  return { id, role: "user", content: "Question", metadata: { attachments: files } };
}
const redact = (text: string) => text;
const material = (entry: MessageAttachment) => ({
  ...entry,
  text: "EXCERPT-" + entry.fileId + "x".repeat(2000),
});

it("keeps the User's order and resolves all names from the authorized directory, even with a different database order", async () => {
  const files = [file(3), file(1), file(2)];
  const source = [turn("message", files)];
  const allowed = new Map([["message", new Map([1, 3].map((id) => [id, file(id)]))]]);
  const result = await projectDocuments(
    source,
    undefined,
    allowed,
    new Map([["message", files.map(material)]]),
    5000,
    redact,
  );
  const text = JSON.stringify(result.messages[0]?.content);
  expect(text.indexOf("file-3")).toBeLessThan(text.indexOf("file-1"));
  expect(text).not.toMatch(/file-2|EXCERPT-2/);
  expect(result.messages[0]?.metadata).not.toHaveProperty("attachments");
  expect(source[0]?.metadata?.attachments).toEqual(files);
});

it("uses an exact fit for the current material and drops history placeholders before the current question or a protected pair", async () => {
  const previous = turn("previous", [file(1)]);
  const current = turn("current", [file(2)]);
  const toolCall: ModelMessage = {
    role: "assistant",
    content: null,
    toolCalls: [{ id: "write", type: "function", function: { name: "write", arguments: "{}" } }],
  };
  const result: ModelMessage = { role: "tool", toolCallId: "write", content: "approved" };
  const messages = [previous, toolCall, result, current];
  const docs = new Map([
    ["previous", [material(file(1))]],
    ["current", [material(file(2))]],
  ]);
  const visible = new Map([
    ["previous", new Map([[1, file(1)]])],
    ["current", new Map([[2, file(2)]])],
  ]);
  const exact = documentTokens([material(file(2))], redact);
  const output = await projectDocuments(messages, "current", visible, docs, exact, redact);
  expect(output.available).toBe(0);
  expect(output.messages[0]?.content).toBe("Question");
  expect(output.messages.slice(1, 3)).toEqual([toolCall, result]);
  expect(output.messages[3]?.content).toContain("EXCERPT-2");
  const smaller = await projectDocuments(messages, "current", visible, docs, exact - 1, redact);
  expect(smaller.messages.slice(0, 2)).toEqual([toolCall, result]);
  expect(smaller.messages[2]?.content).toContain("EXCERPT-2");
});

it("folds the two earlier image turns in sequence and never loads media omitted from the request", async () => {
  const turns = ["older", "previous", "current"];
  const loaded: number[] = [];
  const images = turns.map((_, index) => ({
    ...file(index + 1),
    kind: "image" as const,
    filename: "frame.png",
    mimeType: "image/png",
    text: "Processed.",
    media: {
      tokens: 1800,
      encodedBytes: 500_000,
      load: async () => {
        loaded.push(index);
        return {
          type: "image" as const,
          source: { type: "data" as const, mimeType: "image/webp", value: "UklGRg==" },
        };
      },
    },
  }));
  const visible = new Map(turns.map((id, i) => [id, new Map([[i + 1, images[i]!]])]));
  const materials = new Map(turns.map((id, i) => [id, [images[i]!]]));
  const source = turns.map((id, i) => turn(id, [images[i]!]));
  const exact = documentTokens([images[2]!], redact);
  for (const count of [3, 2, 1]) {
    loaded.length = 0;
    await projectDocuments(source, "current", visible, materials, count * exact, redact);
    expect(loaded).toEqual([0, 1, 2].slice(-count));
  }
  loaded.length = 0;
  await expect(
    projectDocuments(source, "current", visible, materials, 100, redact),
  ).rejects.toThrow("Insufficient attachment context");
  const followup = { id: "followup", role: "user", content: "Again" } as const;
  const result = await projectDocuments(
    [...source, followup],
    "followup",
    visible,
    materials,
    0,
    redact,
  );
  expect(result.messages.at(-1)).toEqual(followup);
  expect(loaded).toHaveLength(0);
  for (const image of images) image.media.encodedBytes = 11 * 1024 * 1024;
  expect(documentTokens(images, redact)).toBe(Infinity);
  await projectDocuments(source, "current", visible, materials, 100000, redact);
  expect(loaded).toEqual([2]);
});

it("counts native PDFs across turns even when only remote IDs are sent", async () => {
  const delivered: number[] = [];
  const files = [18_000_000, 18_000_000, 14_000_000].map((sizeBytes, fileId) => ({
    ...file(fileId + 1),
    sizeBytes,
    kind: "pdf" as const,
    filename: "report.pdf",
    mimeType: "application/pdf",
    text: "Pages",
    media: {
      tokens: 100,
      encodedBytes: 0,
      async load() {
        delivered.push(fileId);
        return {
          type: "document" as const,
          source: { type: "file" as const, provider: "openai", value: "file-" + fileId },
        };
      },
    },
  }));
  expect(documentTokens(files, redact)).toBeLessThan(Infinity);
  files[0]!.sizeBytes++;
  expect(documentTokens(files, redact)).toBe(Infinity);
  const ids = ["older", "previous", "current"];
  await projectDocuments(
    ids.map((id, i) => turn(id, [files[i]!])),
    "current",
    new Map(ids.map((id, i) => [id, new Map([[i + 1, files[i]!]])])),
    new Map(ids.map((id, i) => [id, [files[i]!]])),
    1_000_000,
    redact,
  );
  expect(delivered).toEqual([1, 2]);
});

it("charges scanned pages as image parts and skips rendering when the entire PDF turn is folded", async () => {
  let loads = 0;
  const pdf = {
    ...file(7),
    kind: "pdf" as const,
    sizeBytes: 20_000_000,
    text: "Mixed PDF",
    media: {
      kind: "pages" as const,
      tokens: 3200,
      encodedBytes: 1_000_000,
      async load() {
        loads++;
        return [2, 4].map((pageNumber) => ({
          pageNumber,
          image: {
            type: "image" as const,
            source: { type: "url" as const, value: "https://example.test/" + pageNumber },
          },
        }));
      },
    },
  };
  const turns = ["older", "previous", "current"];
  const source = turns.map((id) => turn(id, [pdf]));
  const visible = new Map(turns.map((id) => [id, new Map([[7, pdf]])]));
  const materials = new Map(turns.map((id) => [id, [pdf]]));
  const cost = documentTokens([pdf], redact);
  expect(documentTokens([pdf, pdf, pdf], redact)).toBeLessThan(Infinity);
  const result = await projectDocuments(source, "current", visible, materials, cost, redact);
  expect(loads).toBe(1);
  expect(result.messages.at(-1)?.content).toMatchObject([
    { type: "text", content: expect.stringContaining('"fileId":7,"page":2') },
    { type: "image", source: { value: "https://example.test/2" } },
    { type: "text", content: expect.stringContaining('"fileId":7,"page":4') },
    { type: "image", source: { value: "https://example.test/4" } },
  ]);
  pdf.media.encodedBytes = 21 * 1024 * 1024;
  expect(documentTokens([pdf], redact)).toBe(Infinity);
});
