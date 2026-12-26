import {
  chat,
  CONTEXT_OVERFLOW_CODE,
  EventType,
  streamToText,
  type ModelMessage,
} from "@tanstack/ai";
import { PERMISSIONS } from "@tenson/shared";
import { expect, it } from "vitest";
import { z } from "zod";

import { defineAgentTool, optimize } from "../../src/server";
import type { SummaryCheckpoint } from "../../src/server/execution/compaction";
import { fakeText } from "../../src/testing";

const tools = (["read", "write"] as const).map((riskLevel) =>
  defineAgentTool({
    name: riskLevel,
    riskLevel,
    permission: PERMISSIONS.SYSTEM_USER_LIST,
    description: riskLevel,
    inputSchema: z.object({}),
  }).server(() => "done"),
);
const profile = { id: "test", tools };
const chain = (name: string): ModelMessage[] => [
  {
    role: "assistant",
    content: null,
    toolCalls: [{ id: name, type: "function", function: { name, arguments: "{}" } }],
  },
  { role: "tool", toolCallId: name, content: `${name} result` },
];

it.each([50, 16_000])(
  "flattens old reads without rewriting approval chains or losing the latest turn (budget %i)",
  async (maxTokens) => {
    const adapter = fakeText();
    let received: ModelMessage[] = [];
    adapter.setResponses([
      ({ request }) => {
        received = request.messages;
        return { text: "ok" };
      },
    ]);
    const messages: ModelMessage[] = [
      { role: "user", content: "previous" },
      ...chain("write"),
      ...chain("read"),
      { role: "assistant", content: "long".repeat(500) },
      { role: "user", content: "latest" },
    ];
    await streamToText(
      chat({
        adapter,
        messages,
        threadId: "tools",
        middleware: optimize(profile, { contextWindow: maxTokens }),
      }),
    );
    expect(received.at(-1)?.content).toBe("latest");
    expect(received.find((row) => row.toolCalls?.[0]?.id === "write")).toMatchObject(
      chain("write")[0]!,
    );
    expect(received.find((row) => row.toolCallId === "write")?.content).toBe("write result");
    expect(JSON.stringify(received)).not.toContain("read result");
    expect(JSON.stringify(messages)).toContain("read result");
  },
);

it("retries context overflow once with fewer messages, then surfaces the second failure", async () => {
  const adapter = fakeText();
  const lengths: number[] = [];
  adapter.chatStream = async function* (request) {
    lengths.push(request.messages.length);
    yield {
      type: EventType.RUN_ERROR as const,
      code: CONTEXT_OVERFLOW_CODE,
      message: "too long",
      timestamp: 0,
    };
  };
  const stream = chat({
    adapter,
    threadId: "overflow",
    middleware: optimize(profile),
    messages: [
      { role: "user", content: "old".repeat(200) },
      { role: "assistant", content: "reply".repeat(200) },
      { role: "user", content: "latest" },
    ],
  });
  const failures = [];
  for await (const chunk of stream) if (chunk.type === "RUN_ERROR") failures.push(chunk);
  expect(lengths).toEqual([3, 2]);
  expect(failures).toHaveLength(1);
});

it("retains both active reads as complete call/result pairs when history is compacted", async () => {
  const adapter = fakeText();
  const messages: ModelMessage[] = [
    { role: "user", content: "old".repeat(200) },
    { role: "assistant", content: "earlier" },
    { role: "user", content: "latest" },
  ];
  for (const id of ["tc_1", "tc_2"]) {
    messages.push(
      {
        role: "assistant",
        content: null,
        toolCalls: [{ id, type: "function", function: { name: "read", arguments: "{}" } }],
      },
      { role: "tool", toolCallId: id, content: id.repeat(160) },
    );
  }
  let received: ModelMessage[] = [];
  adapter.setResponses([
    ({ request }) => {
      received = request.messages;
      return { text: "ok" };
    },
  ]);
  await streamToText(
    chat({
      adapter,
      messages,
      threadId: "paired",
      middleware: optimize(profile, { contextWindow: 160 }),
    }),
  );
  expect(received.slice(-5)).toMatchObject(messages.slice(-5));
});

it("uses the selected window and attachment budget, then rolls the checkpoint forward across runs", async () => {
  const summaryAdapter = fakeText();
  const inputs: string[] = [];
  summaryAdapter.structuredOutput = async ({ chatOptions }) => {
    inputs.push(JSON.stringify(chatOptions.messages));
    const data = { goals: ["launch"], constraints: ["blue"], decisions: [], openQuestions: [] };
    return { data, rawText: JSON.stringify(data) };
  };
  const history: ModelMessage[] = [
    { role: "user", content: "early question" },
    { role: "assistant", content: "long".repeat(700) },
    { role: "user", content: "approved" },
    ...chain("write"),
    { role: "user", content: "recent" },
    { role: "assistant", content: "verbatim" },
    { role: "user", content: "active" },
    ...chain("read"),
  ];
  let checkpoint: SummaryCheckpoint | null = null;
  const store = {
    get: async () => checkpoint,
    set: async (_id: string, value: SummaryCheckpoint) => {
      checkpoint = value;
    },
  };
  async function run(contextWindow: number, attachmentTokens = 0) {
    const adapter = fakeText();
    let sent: ModelMessage[] = [];
    adapter.setResponses([
      ({ request }) => {
        sent = request.messages;
        return { text: "ok" };
      },
    ]);
    await streamToText(
      chat({
        adapter,
        threadId: "rolling",
        messages: history,
        middleware: optimize(profile, { contextWindow, attachmentTokens, summaryAdapter, store }),
      }),
    );
    return sent;
  }
  expect(JSON.stringify(await run(4096))).toContain("early question");
  expect(inputs).toHaveLength(0);
  const sent = await run(4096, 2350);
  expect(inputs).toHaveLength(1);
  expect(inputs[0]).toContain("early question");
  expect(inputs[0]).not.toMatch(/approved|write result|recent|active|read result/);
  expect(JSON.stringify(sent)).toContain("blue");
  expect(sent.slice(-8)).toMatchObject(history.slice(-8));
  expect(JSON.stringify(checkpoint)).not.toContain("early question");
  expect(JSON.stringify(await run(4096))).toContain("blue");
  expect(inputs).toHaveLength(1);
  history.push(
    { role: "assistant", content: "reply".repeat(800) },
    { role: "user", content: "next" },
  );
  await run(1024);
  expect(inputs).toHaveLength(2);
  expect(inputs[1]).toContain("blue");
  expect(inputs[1]).not.toMatch(/early question|write result|next/);
});

it.each(["error", "oversized"])(
  "evicts safely on %s summary and preserves unfinished calls",
  async (mode) => {
    const adapter = fakeText();
    const summaryAdapter = fakeText();
    summaryAdapter.setResponses([
      mode === "error"
        ? { error: "unavailable" }
        : {
            text: JSON.stringify({
              goals: ["huge".repeat(500)],
              constraints: [],
              decisions: [],
              openQuestions: [],
            }),
          },
    ]);
    let sent: ModelMessage[] = [];
    adapter.setResponses([
      ({ request }) => {
        sent = request.messages;
        return { text: "ok" };
      },
    ]);
    const history: ModelMessage[] = [
      { role: "user", content: "old".repeat(800) },
      { role: "user", content: "pending" },
      chain("read")[0]!,
      { role: "user", content: "approval" },
      ...chain("write"),
      { role: "user", content: "current" },
    ];
    await streamToText(
      chat({
        adapter,
        threadId: "safe",
        messages: history,
        middleware: optimize(profile, { contextWindow: 512, summaryAdapter }),
      }),
    );
    expect(summaryAdapter.state.callCount).toBe(1);
    expect(JSON.stringify(sent)).not.toMatch(/oldold|huge/);
    expect(sent.find((row) => row.toolCalls?.[0]?.id === "read")).toMatchObject(chain("read")[0]!);
    expect(sent.slice(-3)).toMatchObject(history.slice(-3));
  },
);
