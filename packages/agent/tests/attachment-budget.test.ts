import type { ModelMessage } from "@tanstack/ai";
import type { MessageAttachment } from "@workspace/shared";
import { expect, it } from "vitest";

import { documentTokens, projectDocuments } from "../src/server/attachment-budget";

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

it("keeps the User's order and resolves all names from the authorized directory, even with a different database order", () => {
  const files = [file(3), file(1), file(2)];
  const source = [turn("message", files)];
  const allowed = new Map([["message", new Map([1, 3].map((id) => [id, file(id)]))]]);
  const result = projectDocuments(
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

it("uses an exact fit for the current material and drops history placeholders before the current question or a protected pair", () => {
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
  const output = projectDocuments(messages, "current", visible, docs, exact, redact);
  expect(output.available).toBe(0);
  expect(output.messages[0]?.content).toBe("Question");
  expect(output.messages.slice(1, 3)).toEqual([toolCall, result]);
  expect(output.messages[3]?.content).toContain("EXCERPT-2");
  const smaller = projectDocuments(messages, "current", visible, docs, exact - 1, redact);
  expect(smaller.messages.slice(0, 2)).toEqual([toolCall, result]);
  expect(smaller.messages[2]?.content).toContain("EXCERPT-2");
});
