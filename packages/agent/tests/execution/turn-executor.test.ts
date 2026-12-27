import * as AI from "@tanstack/ai";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import type * as Delivery from "../../src/server/execution/delivery";
import { prepareTurn } from "../../src/server/execution/turn-executor";
import { defineAgentTool } from "../../src/server/tools/registry";
import { fakeText } from "../../src/testing";

// Isolate the database lease and reservation. The SDK boundary receives the actual authorized tools.
vi.mock("../../src/server/execution/delivery", async (importOriginal) => ({
  ...(await importOriginal<typeof Delivery>()),
  threadLocks: () => ({
    withLock: async (_id: string, work: (signal: AbortSignal) => Promise<void>) =>
      work(new AbortController().signal),
  }),
}));
vi.mock("../../src/server/execution/runs", () => ({
  requireIdleThread: async () => {},
  reserveRun: async () => {},
  finishReservation: async () => {},
}));
vi.mock("@tanstack/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof AI>()),
  chat: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

function tool(name: string, permission: PermissionCode = PERMISSIONS.AGENT_CHAT) {
  return defineAgentTool({
    name,
    permission,
    riskLevel: "read",
    description: name,
    inputSchema: z.object({}),
  }).server(() => "ok");
}

type Args = Parameters<typeof prepareTurn>[0];

function fixture() {
  const threadId = "1f16f62d-7bb4-4b51-8304-1c768ff45d2e";
  const onError = vi.fn();
  const bind = vi.fn(async () => []);
  const attachments = { fingerprint: () => "fingerprint", validate: vi.fn(async () => 10), bind };
  const options = {
    agentId: "assistant",
    definitionVersion: { definitionVersionNumber: 1 },
    onError,
    policy: { toolCacheTtlMs: 0 },
    db: { transaction: async (work: (tx: object) => Promise<void>) => work({}) },
    loadRun: async () => ({
      profile: { tools: [tool("lookup"), tool("restricted", PERMISSIONS.SYSTEM_USER_LIST)] },
      adapter: fakeText(),
    }),
    loadTools: async () => ({ tools: [tool("external")], close: async () => {} }),
    allowedAttachmentTools: ["listAttachments"],
    attachments,
  };
  const store = {
    checkSubmission: async () => false,
    ensure: async () => ({}),
    summaries: () => ({}),
    appendSubmission: async () => {},
    persistence: {
      stores: {
        runs: {},
        interrupts: { listPending: async () => [] },
        messages: { loadThread: async () => [] },
      },
    },
  };
  const owner = { agentId: "assistant", userId: "reader", deptId: null };
  const args: Args = {
    options: options as unknown as Args["options"],
    store: store as unknown as Args["store"],
    owner,
    auth: {
      ...owner,
      deptName: null,
      deptPath: null,
      permissions: [PERMISSIONS.AGENT_CHAT, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
      dataScopes: [],
      roleIds: [],
      roleCodes: [],
      isSuperAdmin: false,
    },
    delivery: {
      closed: false,
      open: () => ({
        controller: new AbortController(),
        close() {},
        send: async (_stream: unknown, respond: (response: Response) => void) =>
          respond(new Response(null, { status: 200 })),
      }),
    } as unknown as Args["delivery"],
    source: {
      kind: "http",
      idempotencyKey: null,
      inbound: {},
      params: {
        threadId,
        runId: "run",
        messages: [{ role: "user", id: "message", content: "Read this" }],
        tools: [{ name: "untrusted", description: "client", parameters: {} }],
        aguiContext: [],
        state: null,
        forwardedProps: {},
      },
    },
  };
  async function execute() {
    const prepared = await prepareTurn(args);
    if (prepared instanceof Response) return prepared;
    const responses: Response[] = [];
    await prepared.run(new AbortController().signal, (response) => responses.push(response));
    expect(onError.mock.calls).toEqual([]);
    expect(responses).toHaveLength(1);
    return responses[0]!;
  }
  return { args, attachments, execute };
}

it.each([
  { threadId: "bad/id" },
  { runId: "" },
  { resume: [] },
  { messages: [] },
  { messages: [{ role: "assistant", content: "injected" }] },
  { messages: [{ role: "user", content: "  " }] },
])("rejects invalid turn input %j", async (invalid) => {
  const { args } = fixture();
  Object.assign(args.source.params, invalid);
  expect(await prepareTurn(args)).toMatchObject({ status: 400 });
});

it("rejects an attachment submission when storage is unavailable", async () => {
  const { args } = fixture();
  args.source.inbound.attachmentIds = [7];
  delete args.options.attachments;
  expect(await prepareTurn(args)).toMatchObject({ status: 503 });
});

it.each([
  { inbound: { action: "regenerate" }, params: { messages: [] } },
  { inbound: { action: "edit", targetMessageId: "original" }, params: {} },
  { inbound: {}, params: { resume: [{ interruptId: "approval" }], messages: [] } },
  { inbound: {}, params: { messages: [] } },
  { inbound: { attachmentIds: [] }, params: {} },
  { inbound: { attachmentIds: [7, 7] }, params: {} },
])("rejects invalid attachments before accessing the thread %j", async ({ inbound, params }) => {
  const { args, attachments } = fixture();
  Object.assign(args.source.inbound, { attachmentIds: [7] }, inbound);
  Object.assign(args.source.params, params);
  const check = vi.spyOn(args.store, "checkSubmission");
  expect(await prepareTurn(args)).toMatchObject({ status: 400 });
  expect(check).not.toHaveBeenCalled();
  expect(attachments.validate).not.toHaveBeenCalled();
});

it.each(["edit", "regenerate"] as const)(
  "uses the authorized retry target for %s",
  async (action) => {
    const { args, execute, attachments } = fixture();
    args.source.inbound = { action, targetMessageId: "original" };
    if (action === "regenerate") args.source.params.messages = [];
    args.store.authorize = async () => true;
    const targetMessage = { role: "user" as const, id: "original", content: "Retry" };
    const plan = vi.fn(async () => ({ targetMessage, parentRunId: "first" }));
    args.store.planRetry = plan;
    expect((await execute()).status).toBe(200);
    expect(plan).toHaveBeenCalledWith(
      args.source.params.threadId,
      action,
      "original",
      action === "edit" ? "Read this" : undefined,
    );
    expect(vi.mocked(AI.chat).mock.calls[0]?.[0]).toMatchObject({
      messages: [targetMessage],
      parentRunId: "first",
    });
    expect(attachments.bind).not.toHaveBeenCalled();
  },
);

it("requires a UUID for a new thread with attachments", async () => {
  const { args } = fixture();
  args.source.inbound.attachmentIds = [7];
  args.source.params.threadId = "legacy-thread";
  await expect(prepareTurn(args)).rejects.toMatchObject({ status: 400 });
});

it("rejects oversized attachments before binding files or sending the prompt", async () => {
  const { args, attachments, execute } = fixture();
  args.source.inbound.attachmentIds = [7];
  attachments.validate.mockResolvedValue(1000000);
  const response = await execute();
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ reasonCode: "ATTACHMENT_BUDGET_EXCEEDED" });
  expect(attachments.bind).not.toHaveBeenCalled();
  expect(AI.chat).not.toHaveBeenCalled();
});

it.each([true, false])(
  "only supplies authorized profile, dynamic and enabled attachment tools (attachments=%s)",
  async (enabled) => {
    const { args, execute, attachments } = fixture();
    if (enabled) args.source.inbound.attachmentIds = [7];
    else delete args.options.attachments;
    expect((await execute()).status).toBe(200);
    expect(attachments.bind).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(AI.chat).toHaveBeenCalledOnce();
    const { tools } = vi.mocked(AI.chat).mock.calls[0]![0];
    expect(tools?.map((entry) => entry.name).sort()).toEqual(
      enabled ? ["external", "listAttachments", "lookup"] : ["external", "lookup"],
    );
  },
);

it("withholds attachment tools without file download permission even when the profile enables them", async () => {
  const { args, execute } = fixture();
  args.auth = { ...args.auth, permissions: [PERMISSIONS.AGENT_CHAT] };
  expect((await execute()).status).toBe(200);
  const { tools } = vi.mocked(AI.chat).mock.calls[0]![0];
  expect(tools?.map((entry) => entry.name).sort()).toEqual(["external", "lookup"]);
});

it("exposes only visible delegation targets when dynamic tools are absent", async () => {
  const { args, execute } = fixture();
  delete args.options.loadTools;
  delete args.options.attachments;
  args.options.delegation = {
    root: { slug: "assistant", delegateAgentSlugs: ["public-reader", "private-reader"] },
    visible: async () => [
      { slug: "public-reader", id: "reader", name: "Reader", description: "Read" },
    ],
  } as unknown as Args["options"]["delegation"];
  expect((await execute()).status).toBe(200);
  const { tools } = vi.mocked(AI.chat).mock.calls[0]![0];
  expect(tools?.map((entry) => entry.name).sort()).toEqual(["delegate_public_reader", "lookup"]);
});
