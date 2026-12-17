import {
  chat,
  CONTEXT_OVERFLOW_CODE,
  EventType,
  streamToText,
  type ModelMessage,
} from "@tanstack/ai";
import { PERMISSIONS } from "@workspace/shared";
import { expect, it } from "vitest";
import { z } from "zod";

import { defineAgentTool, optimize } from "../src/server";
import { fakeText } from "../src/testing";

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
      chat({ adapter, messages, threadId: "tools", middleware: optimize(profile, maxTokens) }),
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
