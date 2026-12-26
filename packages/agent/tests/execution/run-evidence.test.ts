import { chat } from "@tanstack/ai";
import { toolCacheMiddleware } from "@tanstack/ai/middlewares";
import type { schema } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import { createEvidenceRecorder, evidenceSummary } from "../../src/server/execution/run-evidence";
import { authorizationSummary } from "../../src/server/execution/runs";
import {
  defineAgentTool,
  ToolRegistry,
  type AgentAuthContext,
} from "../../src/server/tools/registry";
import { fakeText } from "../../src/testing";

const auth: AgentAuthContext = {
  userId: "user",
  deptId: 2,
  deptName: "Dept",
  deptPath: "1.2",
  isSuperAdmin: false,
  roleCodes: ["role"],
  roleIds: [3],
  permissions: [PERMISSIONS.AGENT_CHAT],
  dataScopes: [{ roleId: 3, roleCode: "role", dataScope: "CUSTOM", customDeptIds: [7, 8] }],
  sessionId: "private-session",
};
const scope = { agentSlug: "agent", definitionVersionNumber: 4, delegationPath: [] };
const config = {
  permission: PERMISSIONS.AGENT_CHAT,
  riskLevel: "read",
  description: "test",
  inputSchema: z.object({ value: z.string() }),
} as const;

it.each([
  ["session", {}],
  ["automation", { automationId: 8 }],
  ["api_key", { apiKeyId: "public-id" }],
] as const)("allowlists %s Authorization Snapshot fields", (authChannel, identity) => {
  expect(authorizationSummary({ ...auth, ...identity })).toEqual({
    userId: "user",
    deptId: 2,
    deptName: "Dept",
    isSuperAdmin: false,
    roleCodes: ["role"],
    dataScopes: [{ roleCode: "role", dataScope: "CUSTOM", customDeptCount: 2 }],
    authChannel,
    apiKeyId: authChannel === "api_key" ? "public-id" : null,
    automationId: authChannel === "automation" ? 8 : null,
    apiKeyScoped: authChannel === "api_key",
    permissionCount: 1,
  });
});

it("redacts before truncating at the serialized JSON byte boundary", () => {
  const input = {
    password: "private",
    note: "Bearer hidden",
    bytes: Buffer.from("binary"),
    raw: new Uint8Array([123]),
    text: '界😀"\\'.repeat(4000),
  };
  const { summary, truncated, originalBytes } = evidenceSummary(input);
  expect(originalBytes).toBeGreaterThan(4096);
  expect(truncated).toBe(true);
  expect(summary).not.toMatch(/private|hidden|binary|123|�/);
  expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThanOrEqual(4096);
  expect(evidenceSummary("a".repeat(4094))).toMatchObject({
    truncated: false,
    originalBytes: 4096,
  });
});

const source = {
  knowledgeBaseId: 7,
  knowledgeBaseName: "Source",
  documentId: 8,
  documentName: "Doc",
  sectionId: null,
  headingPath: ["Part"],
  ordinal: 1,
  location: { unit: "page", start: 1, end: 1 },
  hybridScore: 0.9,
  rerankScore: null,
  rerankStatus: "disabled",
  excerpt: "Excerpt",
};

function searchTool(hit: typeof source) {
  return defineAgentTool({
    ...config,
    name: "search",
    resultMetadataSchema: z.object({ sources: z.array(z.unknown()) }),
    evidence: { retrievals: (metadata) => metadata.sources as (typeof source)[] },
  }).server((_, ctx) => {
    ctx.setResultMetadata?.({ sources: [hit] });
    return { sources: [hit] };
  });
}

it("strips NUL from PostgreSQL Run Evidence without changing tool inputs or original byte counts", async () => {
  const scriptPath = "scripts/run.py\0.py";
  const tools = [
    defineAgentTool({
      ...config,
      name: "run",
      inputSchema: z.object({ scriptPath: z.string() }),
      evidence: { kind: "sandbox" },
    }).server(({ scriptPath: path }) => ({ ok: !path.includes("\0"), errorCode: "FOR\0BIDDEN" })),
    defineAgentTool({ ...config, name: "lookup" }).server(() => ({
      error: "bad\0 input",
      details: [{ "no\0te": "a\0b\0c", literal: "\\u0000" }],
    })),
    searchTool({
      ...source,
      documentName: "Do\0c",
      headingPath: ["Pa\0rt"],
      excerpt: "a\0b\0c",
    }),
  ];
  const registry = new ToolRegistry({ id: "agent", tools });
  const adapter = fakeText();
  adapter.setResponses([
    {
      toolCalls: [
        { name: "run", input: { scriptPath } },
        { name: "lookup", input: { value: "s\0k-private" } },
        { name: "search", input: { value: "query" } },
      ],
    },
    { text: "done" },
  ]);
  const write = vi.fn(async () => {});
  await chat({
    adapter,
    threadId: "thread",
    stream: false,
    context: auth,
    messages: [{ role: "user", content: "test" }],
    tools: registry.tools(auth),
    middleware: [createEvidenceRecorder("run", write)(scope, registry)],
  });
  expect(write).toHaveBeenCalledWith(
    [
      expect.objectContaining({
        argsSummary: { scriptPath: "scripts/run.py.py" },
        argsOriginalBytes: Buffer.byteLength(JSON.stringify({ scriptPath })),
        outputSummary: { ok: false },
        errorCode: "FORBIDDEN",
      }),
      expect.objectContaining({
        argsSummary: { value: "[REDACTED]" },
        outputSummary: { error: "bad input", details: [{ note: "abc", literal: "\\u0000" }] },
        errorMessage: "bad input",
      }),
      expect.objectContaining({ outputSummary: { sourceCount: 1 } }),
    ],
    [expect.objectContaining({ documentName: "Doc", headingPath: ["Part"], excerpt: "abc" })],
  );
});

it("orders calls across phases, captures errors and cache hits, and isolates retrieval text from tool summaries", async () => {
  const hit = { ...source, excerpt: "sk-private " + "😀".repeat(600) };
  const read = vi.fn(() => ({ secret: "hidden", note: "Bearer hidden", text: "界".repeat(4096) }));
  const tools = [
    defineAgentTool({ ...config, name: "lookup", cache: true }).server(read),
    defineAgentTool({ ...config, name: "external", evidence: { kind: "mcp" } }).server(() => {
      throw new Error("password=private");
    }),
    defineAgentTool({ ...config, name: "compute", evidence: { kind: "sandbox" } }).server(() => ({
      ok: true,
      stdout: "private",
      stderr: "hidden",
    })),
    searchTool(hit),
  ];
  const registry = new ToolRegistry({ id: "agent", tools });
  const calls: (typeof schema.agentRunToolCalls.$inferInsert)[] = [];
  const hits: (typeof schema.agentRunRetrievals.$inferInsert)[] = [];
  const recorder = createEvidenceRecorder("parent", async (rows, sources) => {
    calls.push(...rows);
    hits.push(...sources);
  });
  const adapter = fakeText();
  const step = (name: string, id: string) => ({
    toolCalls: [{ id, name, input: { value: "sk-private " + "界".repeat(2048) } }],
  });
  adapter.setResponses([
    step("lookup", "first"),
    step("lookup", "again"),
    step("external", "fail"),
    step("compute", "sandbox"),
    step("search", "hit"),
    { text: "done" },
  ]);
  await chat({
    adapter,
    threadId: "thread",
    stream: false,
    context: auth,
    messages: [{ role: "user", content: "private" }],
    tools: registry.tools(auth),
    middleware: [
      recorder(
        { ...scope, delegationPath: ["child"] },
        registry,
        undefined,
        toolCacheMiddleware({ toolNames: ["lookup"] }),
      ),
    ],
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(calls).toMatchObject([
    { sequence: 1, fromCache: false, kind: "builtin", argsTruncated: true, outputTruncated: true },
    { sequence: 2, fromCache: true, toolCallId: "again", status: "completed" },
    { sequence: 3, kind: "mcp", status: "failed", errorMessage: "password=[REDACTED]" },
    { sequence: 4, kind: "sandbox", outputSummary: { ok: true } },
    { sequence: 5, outputSummary: { sourceCount: 1 } },
  ]);
  expect(JSON.stringify(calls)).not.toMatch(/private|hidden|😀|stdout|stderr/);
  expect(hits).toMatchObject([
    {
      sequence: 1,
      runId: "parent",
      agentSlug: "agent",
      definitionVersionNumber: 4,
      delegationPath: ["child"],
      toolCallId: "hit",
      knowledgeBaseId: 7,
    },
  ]);
  expect(Array.from(hits[0]!.excerpt)).toHaveLength(500);
  expect(hits[0]!.excerpt).not.toContain("private");
});

it("records a write preview even though the SDK skips execution and tool hooks", async () => {
  const execute = vi.fn();
  const tool = defineAgentTool({ ...config, name: "change", riskLevel: "write" }).server(execute);
  const registry = new ToolRegistry({ id: "agent", tools: [tool] });
  const adapter = fakeText();
  adapter.setResponses([
    { toolCalls: [{ id: "propose", name: "change", input: { value: "sk-private" } }] },
  ]);
  const write = vi.fn(async () => {});
  await chat({
    adapter,
    threadId: "thread",
    stream: false,
    context: auth,
    messages: [{ role: "user", content: "do it" }],
    tools: registry.tools(auth),
    middleware: [createEvidenceRecorder("run", write)(scope, registry)],
  });
  expect(execute).not.toHaveBeenCalled();
  expect(write).toHaveBeenCalledWith(
    [
      expect.objectContaining({
        toolCallId: "propose",
        status: "interrupted",
        riskLevel: "write",
        argsSummary: { value: "[REDACTED]" },
      }),
    ],
    [],
  );
});

it("keeps parent dispatch order when child evidence arrives first, even with reused call IDs", async () => {
  const rows: (typeof schema.agentRunToolCalls.$inferInsert)[] = [];
  const record = createEvidenceRecorder("parent", async (calls) => {
    rows.push(...calls);
  });
  const child = new ToolRegistry({
    id: "child",
    tools: [
      defineAgentTool({ ...config, name: "inspect", lazy: true }).server(() => ({ count: 1 })),
    ],
  });
  const delegate = defineAgentTool({
    ...config,
    name: "dispatch",
    evidence: { kind: "delegation" },
  }).server(async () => {
    const adapter = fakeText();
    adapter.setResponses([
      {
        toolCalls: [
          { id: "discover", name: "__lazy__tool__discovery__", input: { toolNames: ["inspect"] } },
        ],
      },
      { toolCalls: [{ id: "shared", name: "inspect", input: { value: "ok" } }] },
      { text: "private child reply" },
    ]);
    const answer = await chat({
      adapter,
      threadId: "thread",
      stream: false,
      context: auth,
      messages: [{ role: "user", content: "private task" }],
      tools: child.tools(auth),
      lazyToolsConfig: { includeDescription: "first-sentence" },
      middleware: [
        record(
          { agentSlug: "child", definitionVersionNumber: 5, delegationPath: ["child"] },
          child,
        ),
      ],
    });
    return { ok: true, answer: answer.text };
  });
  const parent = new ToolRegistry({ id: "agent", tools: [delegate] });
  const adapter = fakeText();
  adapter.setResponses([
    { toolCalls: [{ id: "shared", name: "dispatch", input: { value: "private task" } }] },
    { text: "done" },
  ]);
  await chat({
    adapter,
    threadId: "thread",
    stream: false,
    context: auth,
    messages: [{ role: "user", content: "private" }],
    tools: parent.tools(auth),
    middleware: [record(scope, parent)],
  });
  expect(rows).toMatchObject([
    { sequence: 2, toolCallId: "discover", agentSlug: "child", definitionVersionNumber: 5 },
    { sequence: 3, toolCallId: "shared", toolName: "inspect", delegationPath: ["child"] },
    {
      sequence: 1,
      toolCallId: "shared",
      kind: "delegation",
      agentSlug: "agent",
      definitionVersionNumber: 4,
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
});
