import { createMeter, type UsageEvent } from "@tenson/metering";
import { expect, expectTypeOf, it } from "vitest";
import { z } from "zod";

import { ActivityQuotaError, extract, summarize } from "../../src/activities";
import { judge } from "../../src/server/evaluators/llm-judge";
import { meteringMiddleware } from "../../src/server/execution/middleware";
import { chat, fakeText } from "../../src/testing";

const outputSchema = z.object({ department: z.string(), count: z.number() });
const owner = { userId: "user", deptId: 7, agentId: "report", traceId: "trace" };
function activity() {
  const events: UsageEvent[] = [];
  const meter = {
    ...createMeter(async (event) => {
      events.push(event);
    }),
    admit: async () => ({ status: 200 as const }),
  };
  return { events, options: { meter, owner, text: "Sales: 3", threadId: "job-1" } };
}

it("bills the same model usage as request plus tokens for chat and extraction, and only eval.judge for a judge", async () => {
  const { events, options } = activity();
  const adapter = fakeText();
  const schema = z.object({ relevance: z.boolean(), tool_selection: z.boolean() });
  const data = { relevance: true, tool_selection: false };
  adapter.structuredOutput = async () => ({
    data,
    rawText: JSON.stringify(data),
    usage: { promptTokens: 6, completionTokens: 3, totalTokens: 9, cost: 0.0000251 },
  });
  const { middleware } = await meteringMiddleware(
    options.meter,
    {
      ...owner,
      deptPath: "7",
      deptName: "Sales",
      isSuperAdmin: false,
      roleIds: [],
      roleCodes: [],
      permissions: [],
      dataScopes: [],
    },
    owner.agentId,
  );
  await chat({
    adapter,
    threadId: "chat",
    messages: [{ role: "user", content: options.text }],
    outputSchema: schema,
    stream: false,
    middleware: [middleware!],
  });
  const normal = [
    { metricCode: "ai.requests", quantity: "1", costMicroUsd: "0" },
    { metricCode: "ai.tokens", quantity: "9", costMicroUsd: "26" },
  ];
  expect(events).toMatchObject(normal);
  await extract({ ...options, adapter, outputSchema: schema });
  expect(events).toMatchObject([...normal, ...normal]);
  await judge(adapter, { prompt: options.text, answer: "Three", tools: [] }, owner, options.meter);
  expect(events).toMatchObject([
    ...normal,
    ...normal,
    { metricCode: "eval.judge", quantity: "9", costMicroUsd: "26" },
  ]);
});

it("returns typed single and progressive extraction and settles usage before the final object", async () => {
  const { events, options } = activity();
  const adapter = fakeText();
  const data = { department: "Sales", count: 3 };
  adapter.setResponses([{ text: JSON.stringify(data) }, { text: JSON.stringify(data) }]);
  const input = { ...options, adapter, outputSchema };
  const result = await extract(input);
  expectTypeOf(result).toEqualTypeOf(data);
  expect(result).toEqual(data);
  const parts = [];
  for await (const part of extract({ ...input, stream: true })) {
    if (part.type === "partial")
      expectTypeOf(part.partial.count).toEqualTypeOf<number | undefined>();
    else expectTypeOf(part.final).toEqualTypeOf(data);
    parts.push(part);
  }
  expect(parts).toContainEqual({ type: "partial", partial: data });
  expect(parts.at(-1)).toEqual({ type: "final", final: data });
  expect(events.map((e) => e.metricCode)).toEqual([
    "ai.requests",
    "ai.tokens",
    "ai.requests",
    "ai.tokens",
  ]);
  for (const event of events) {
    expect(event).toMatchObject({ ...owner, metadata: { activity: "extract" } });
    expect(BigInt(event.quantity)).toBeGreaterThan(0n);
  }
});

it("does not present malformed data as final or call a provider after quota denial", async () => {
  const { options } = activity();
  const adapter = fakeText();
  adapter.setResponses([{ text: '{"count":false}' }]);
  const input = { ...options, outputSchema, adapter };
  const parts: unknown[] = [];
  const consume = async () => {
    for await (const part of extract({ ...input, stream: true })) parts.push(part);
  };
  await expect(consume()).rejects.toThrow();
  expect(parts).toHaveLength(0);
  await expect(
    extract({ ...input, meter: { ...options.meter, admit: async () => ({ status: 402 }) } }),
  ).rejects.toThrow(ActivityQuotaError);
  expect(adapter.state.callCount).toBe(1);
});

it("meters a Scheduled Job summary including provider cost", async () => {
  const { options, events } = activity();
  const result = await summarize({
    ...options,
    adapter: {
      kind: "summarize",
      name: "test",
      model: "local",
      "~types": { providerOptions: {} },
      summarize: async () => ({
        id: "summary",
        model: "local",
        summary: "Three in Sales",
        usage: { promptTokens: 6, completionTokens: 3, totalTokens: 9, cost: 0.000025 },
      }),
    },
  });
  expect(result.summary).toBe("Three in Sales");
  expect(events).toMatchObject([
    { ...owner, metricCode: "ai.requests", quantity: "1" },
    { ...owner, metricCode: "ai.tokens", quantity: "9", costMicroUsd: "25" },
  ]);
});
