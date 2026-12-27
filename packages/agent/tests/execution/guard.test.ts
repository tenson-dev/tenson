import { chat, streamToText } from "@tanstack/ai";
import { PERMISSIONS } from "@tenson/shared";
import { RedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import {
  type AgentAuthContext,
  defineAgentProfile,
  defineAgentTool,
  ToolRegistry,
} from "../../src/server";
import { runtimeEvalMiddleware, type Evaluation } from "../../src/server/evaluators/runtime";
import { scopedToolCache } from "../../src/server/tools/tool-cache";
import { fakeText } from "../../src/testing";

const permission = PERMISSIONS.SYSTEM_USER_LIST;
const config = {
  permission,
  riskLevel: "read",
  description: "Find a User",
  inputSchema: z.object({}),
} as const;
const execute = vi.fn(() => "allowed");
const server = defineAgentTool({ ...config, name: "findUser" }).server(execute);
const client = defineAgentTool({ ...config, name: "showUser" }).client();
const registry = new ToolRegistry(defineAgentProfile({ id: "assistant", tools: [server, client] }));
const auth: AgentAuthContext = {
  userId: "user",
  deptId: null,
  deptPath: null,
  deptName: null,
  isSuperAdmin: false,
  roleIds: [],
  roleCodes: [],
  permissions: [permission],
  dataScopes: [],
};

it("defers guard and sampled scores for chat but does not enqueue any work from judge context", async () => {
  const adapter = fakeText();
  const events: Evaluation[] = [];
  const run = { threadId: "example", runId: "first", agentId: "assistant" };
  for (const [skipEval, sampleRate, expectedKinds] of [
    [true, 1, []],
    [false, 0, ["rule"]],
    [false, 1, ["judge", "rule"]],
  ] as const) {
    const offset = events.length;
    adapter.setResponses([{ text: "Done" }]);
    const evaluation = runtimeEvalMiddleware(
      run,
      auth,
      {
        sampleRate,
        enqueue: async (event) => {
          events.push(event);
        },
      },
      [],
      (text) => text,
    );
    await chat({
      adapter,
      context: { skipEval },
      threadId: run.threadId,
      runId: run.runId,
      messages: [{ role: "user", content: "Ask" }],
      stream: false,
      middleware: [evaluation.middleware],
    });
    expect(
      events
        .slice(offset)
        .map((event) => event.kind)
        .sort(),
    ).toEqual(expectedKinds);
  }
  expect(events).toHaveLength(3);
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "rule",
        rule: { name: "runtime_guard_pass", violations: [] },
      }),
      expect.objectContaining({
        kind: "judge",
        input: { prompt: "Ask", answer: "Done", tools: [] },
      }),
    ]),
  );
});

it.each(["aborted", "failed", "completed"])(
  "reports guard checks but only scores a finished approval resume (%s)",
  async (status) => {
    const adapter = fakeText();
    const abortController = new AbortController();
    adapter.setResponses([
      () => {
        if (status === "aborted") abortController.abort();
        return status === "failed" ? { error: "Provider unavailable" } : { text: "Done" };
      },
    ]);
    const run = { threadId: "example", runId: "resume", agentId: "assistant" };
    const events: Evaluation[] = [];
    const evaluation = runtimeEvalMiddleware(
      run,
      auth,
      {
        sampleRate: 0,
        enqueue: async (event) => {
          events.push(event);
        },
      },
      [{ interruptId: "review", decision: "approved" }],
      (text) => text,
    );
    const stream = chat({
      adapter,
      abortController,
      context: { skipEval: false },
      threadId: run.threadId,
      runId: run.runId,
      messages: [{ role: "user", content: "Resume" }],
      middleware: [evaluation.middleware],
    });
    const types = [];
    for await (const chunk of stream) types.push(chunk.type);
    expect(types.includes("RUN_ERROR")).toBe(status === "failed");
    expect(abortController.signal.aborted).toBe(status === "aborted");
    expect(events).toHaveLength(status === "completed" ? 2 : 1);
    expect(events).toContainEqual({
      kind: "rule",
      run,
      rule: { name: "runtime_guard_pass", violations: [] },
    });
    const approvals = events.filter(
      (event) => event.kind === "rule" && event.rule.name === "approval_outcome",
    );
    expect(approvals).toEqual(
      status === "completed"
        ? [
            {
              kind: "rule",
              run,
              subjectId: "review",
              rule: { name: "approval_outcome", decision: "approved" },
            },
          ]
        : [],
    );
  },
);

async function run(allowed: boolean) {
  const context = allowed ? auth : { ...auth, apiKeyId: "restricted", permissions: [] };
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        { name: "findUser", input: {} },
        { name: "showUser", input: {} },
      ],
    },
    { text: "Done" },
  ]);
  // Deliberately pass the unpruned set to exercise the final guard independently of discovery.
  return streamToText(
    chat({
      adapter,
      threadId: "guard",
      messages: [{ role: "user", content: "Show" }],
      context,
      tools: [server.tool, client.tool],
      middleware: [registry.guard(context)],
    }),
  );
}

it("prunes the effective Permission subset and denies forged server and client calls even if discovery is bypassed", async () => {
  expect(registry.tools(auth).map((tool) => tool.name)).toEqual(["findUser", "showUser"]);
  expect(registry.tools({ ...auth, permissions: [] })).toEqual([]);
  const denied = await run(false);
  expect(execute).not.toHaveBeenCalled();
  expect(denied.text).toBe("Done");
  expect(JSON.stringify(denied.chunks)).not.toContain("showUser");
  const allowed = await run(true);
  expect(execute).toHaveBeenCalledOnce();
  expect(JSON.stringify(allowed.chunks)).toContain("showUser");
});

it("retains result metadata on hits without sharing results across Users, Department paths or API Keys", async () => {
  const container = await new RedisContainer("redis:7-alpine").start();
  const redis = new Redis(container.getConnectionUrl());
  try {
    let reads = 0;
    const lookup = defineAgentTool({
      ...config,
      name: "summary",
      cache: true,
      resultMetadataSchema: z.object({ label: z.string() }),
    }).server((_, ctx) => {
      reads++;
      ctx.setResultMetadata?.({ label: `card-${reads}` });
      return { count: reads };
    });
    const tools = new ToolRegistry({ id: "reports", tools: [lookup] });
    async function summary(context: AgentAuthContext) {
      const adapter = fakeText();
      adapter.setResponses([{ toolCalls: [{ name: "summary", input: {} }] }, { text: "Done" }]);
      const result = await streamToText(
        chat({
          adapter,
          context,
          threadId: "summary",
          messages: [{ role: "user", content: "Check" }],
          tools: tools.tools(context),
          middleware: [
            tools.guard(context),
            scopedToolCache(
              redis,
              "test:",
              "reports",
              context,
              tools.cachedTools(context),
              (cause) => {
                throw cause;
              },
            ),
          ],
        }),
      );
      return result.chunks.find((part) => part.type === "TOOL_CALL_RESULT");
    }
    const first = { ...auth, deptPath: "1.2" };
    for (const [context, expected] of [
      [first, 1],
      [first, 1],
      [{ ...first, userId: "other" }, 2],
      [{ ...first, deptPath: "1.3" }, 3],
      [{ ...first, apiKeyId: "key" }, 4],
      [{ ...first, tenantId: "future" }, 5],
    ] as const) {
      const result = await summary(context);
      expect(result?.content).toBe(JSON.stringify({ count: expected }));
      expect(JSON.stringify(result?.metadata)).toContain(`card-${expected}`);
    }
  } finally {
    redis.disconnect();
    await container.stop();
  }
}, 120_000);
