import { randomUUID } from "node:crypto";

import { RedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createAgentMemory, type MemoryModels, type AgentAuthContext } from "../src/server";
import { chat, fakeText } from "../src/testing";

let cache: Awaited<ReturnType<RedisContainer["start"]>>;
let client: Redis;
beforeAll(async () => {
  cache = await new RedisContainer("redis:7-alpine").start();
  client = new Redis(cache.getConnectionUrl());
});
afterAll(async () => {
  client?.disconnect();
  await cache?.stop();
});

type Model = ReturnType<MemoryModels>;
const preference = (text: string) => ({ kind: "preference" as const, text, importance: 0.9 });
const latte = "我的首选是拿铁";
const black = "我现在只喝美式";
const code = "我用 TypeScript";
const forget = "请忘记我的咖啡偏好";

function conversation() {
  const auth: AgentAuthContext = {
    userId: randomUUID(),
    deptId: null,
    deptPath: null,
    deptName: null,
    isSuperAdmin: false,
    roleIds: [],
    roleCodes: [],
    permissions: [],
    dataScopes: [],
  };
  const onError = vi.fn();
  const store = createAgentMemory({ client, prefix: "test:memory:", onError });
  const decide = vi.fn<Model["decide"]>(async () => ({ action: "ADD", targets: [] }));
  const extract = vi.fn<Model["extract"]>(async (text) =>
    text === forget ? [{ kind: "forget", text: "咖啡偏好", importance: 0 }] : [preference(text)],
  );
  const embed = vi.fn<Model["embed"]>(async (text) =>
    text === code ? [0, 0, 1] : text === black ? [0, 1, 0] : [1, 0, 0],
  );
  const reembed = vi.fn(async (texts: string[]) => texts.map(() => [0, 1]));
  let embeddingModel = "original";
  const memory = store.withModels(() => ({ extract, decide, embed, embeddingModel, reembed }));
  async function send(content: string, skipSave = false) {
    const adapter = fakeText();
    let prompt = "";
    adapter.setResponses([
      ({ request }) => {
        prompt = JSON.stringify(request.systemPrompts);
        return { text: "收到" };
      },
    ]);
    for await (const chunk of chat({
      threadId: randomUUID(),
      adapter,
      messages: [{ role: "user", content }],
      middleware: [memory.middleware(auth, { skipSave })],
    }))
      expect(chunk.type).not.toBe("RUN_ERROR");
    return prompt;
  }
  return {
    send,
    reembed,
    switchModel: () => {
      embeddingModel = "new";
      embed.mockResolvedValue([0, 1]);
    },
    list: () => store.list(auth),
    remove: (id: string) => store.delete(auth, id),
    decide,
    extract,
    embed,
    onError,
  };
}

it("re-embeds saved text once on next use and keeps Account Center identities after a model change", async () => {
  const { send, list, switchModel, reembed, onError } = conversation();
  await send(latte);
  await send(code);
  const before = await list();
  switchModel();
  expect(await list()).toEqual(before);
  expect(reembed).not.toHaveBeenCalled();
  const prompt = await send("coffee", true);
  expect(reembed).toHaveBeenCalledOnce();
  expect(reembed.mock.calls[0]![0]).toEqual(expect.arrayContaining([latte, code]));
  expect(prompt).toContain(latte);
  expect(prompt).toContain(code);
  expect(await send("coffee", true)).toContain(latte);
  expect(reembed).toHaveBeenCalledOnce();
  expect(await list()).toEqual(before);
  expect(onError).not.toHaveBeenCalled();
});

it("does not restore a fact deleted while a replacement embedding is in flight", async () => {
  const { send, list, remove, switchModel, reembed } = conversation();
  await send(latte);
  const [original] = await list();
  switchModel();
  reembed.mockImplementationOnce(async () => {
    await remove(original!.id);
    return [[0, 1]];
  });
  expect(await send("coffee", true)).not.toContain(latte);
  expect(reembed).toHaveBeenCalledOnce();
  expect(await list()).toEqual([]);
});

it("keeps a single identity for a preference across threads and only forgets the selected topic", async () => {
  const { send, list, decide, extract, onError } = conversation();
  await send(latte);
  const first = (await list())[0]!;
  await send(latte);
  expect(decide).not.toHaveBeenCalled();
  decide.mockResolvedValueOnce({ action: "NONE", targets: [] });
  await send("我最喜欢喝拿铁咖啡");
  expect(await list()).toEqual([first]);
  await send(code);
  const other = (await list()).find((item) => item.text === code)!;
  extract.mockResolvedValueOnce([]);
  await send("今天临时喝杯美式");
  expect(await list()).toContainEqual(first);
  decide.mockImplementationOnce(async (_, __, candidates) => ({
    action: "UPDATE",
    targets: [candidates.indexOf(latte)],
  }));
  await send(black);
  expect(await list()).toContainEqual({ id: first.id, text: black });
  expect(await list()).toHaveLength(2);
  const recalled = await send(black, true);
  expect(recalled).toContain(black);
  expect(recalled).not.toContain(latte);
  expect(await send(latte, true)).not.toContain(black);
  decide.mockImplementationOnce(async (_, __, candidates) => ({
    action: "DELETE",
    targets: [candidates.indexOf(black)],
  }));
  await send(forget);
  expect(await list()).toEqual([other]);
  expect(await send(black, true)).not.toContain(black);
  expect(onError).not.toHaveBeenCalled();
});

it("rejects deletion from a statement, invented targets and partial writes in a single turn", async () => {
  const { send, list, decide, extract, onError } = conversation();
  await send(latte);
  const before = await list();
  decide.mockResolvedValueOnce({ action: "DELETE", targets: [0] });
  await send(black);
  expect(await list()).toEqual(before);
  extract.mockResolvedValueOnce([
    preference(code),
    { kind: "forget", text: "咖啡偏好", importance: 0 },
  ]);
  decide
    .mockResolvedValueOnce({ action: "ADD", targets: [] })
    .mockResolvedValueOnce({ action: "DELETE", targets: [0, 99] });
  await send("我用 TypeScript，请忘记咖啡偏好");
  expect(await list()).toEqual(before);
  expect(onError).toHaveBeenCalledTimes(2);
});

it("does not resurrect a memory deleted in Account Center while the model is deciding", async () => {
  const { send, list, decide, remove, onError } = conversation();
  await send(latte);
  const first = (await list())[0]!;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  decide.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { action: "UPDATE", targets: [0] };
  });
  const pending = send(black);
  await started.promise;
  try {
    expect(await remove(first.id)).toBe(true);
  } finally {
    release.resolve();
  }
  await pending;
  expect(await list()).toEqual([]);
  expect(onError).toHaveBeenCalledOnce();
});
