import { type Usage } from "@tenson/metering";
import { expect, it } from "vitest";

import { judge } from "../../src/server/evaluators/llm-judge";
import { evaluateRule } from "../../src/server/evaluators/rules";
import { fakeText } from "../../src/testing";

it("judges relevance and tool choice with one metered model call", async () => {
  const adapter = fakeText();
  adapter.setResponses([{ text: '{"relevance":true,"tool_selection":false}' }]);
  const usage: Usage[] = [];
  const result = await judge(
    adapter,
    { prompt: "Count bans", answer: "Two", tools: ["openUsers"] },
    { userId: "me", deptId: 7, agentId: "copilot" },
    {
      admit: async () => ({ status: 200 }),
      record(event) {
        usage.push(event);
      },
    },
  );
  expect(result).toEqual({ relevance: 1, tool_selection: 0 });
  expect(adapter.state.callCount).toBe(1);
  expect(usage).toMatchObject([
    { userId: "me", deptId: 7, metricCode: "eval.judge", metadata: { skipEval: true } },
  ]);
  expect(usage[0]!.quantity).toBeGreaterThan(0n);
});

it("does not invoke or charge the model when the judge budget is exhausted", async () => {
  const adapter = fakeText();
  const usage: Usage[] = [];
  const result = await judge(
    adapter,
    { prompt: "Hi", answer: "Hello", tools: [] },
    { userId: "me", deptId: null },
    {
      admit: async (request) =>
        request.metricCode === "eval.judge" ? { status: 402 } : { status: 200 },
      record(event) {
        usage.push(event);
      },
    },
  );
  expect(result).toBeUndefined();
  expect(adapter.state.callCount).toBe(0);
  expect(usage).toEqual([]);
});

it("settles billed judge tokens and provider cost even for an invalid answer", async () => {
  const adapter = fakeText();
  adapter.structuredOutput = async () => ({
    data: {},
    rawText: "{}",
    usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7, cost: 0.000025 },
  });
  const usage: Usage[] = [];
  await expect(
    judge(
      adapter,
      { prompt: "Hi", answer: "Hello", tools: [] },
      { userId: "me", deptId: null },
      {
        admit: async () => ({ status: 200 }),
        record(event) {
          usage.push(event);
        },
      },
    ),
  ).rejects.toThrow();
  expect(usage).toMatchObject([{ metricCode: "eval.judge", quantity: 7n, costMicroUsd: 25n }]);
});

it("scores only the approval decision, actual guard violations and terminal task outcomes", () => {
  for (const [decision, value] of [
    ["approved", 1],
    ["edited", 0.5],
    ["rejected", 0],
  ] as const)
    expect(evaluateRule({ name: "approval_outcome", decision })).toBe(value);
  expect(evaluateRule({ name: "runtime_guard_pass", violations: [] })).toBe(1);
  for (const violation of ["permission", "skill", "redaction", "data_scope"] as const)
    expect(evaluateRule({ name: "runtime_guard_pass", violations: [violation] })).toBe(0);
  expect(evaluateRule({ name: "task_execution_success", status: "completed" })).toBe(1);
  expect(evaluateRule({ name: "task_execution_success", status: "failed" })).toBe(0);
});
