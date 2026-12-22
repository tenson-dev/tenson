import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";

import { agentTurn as input } from "../support/agent-turn";
import { createApiTestHarness, createTestSession } from "../support/harness";

const path = "/api/agents/copilot/chat";
const memories = "/api/agents/memories";

it("isolates Agent Memory between a Session and two API Keys of the same User", async ({
  onTestFinished,
}) => {
  const adapter = fakeText();
  const h = await createApiTestHarness({ seed: true, agent: { adapter } });
  onTestFinished(() => h.dispose());
  const alice = await h.signIn("admin", "Admin123!");
  async function issue(name: string) {
    const issued = await alice.json("/api/me/api-keys", "POST", {
      name,
      permissions: [PERMISSIONS.AGENT_CHAT],
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(issued.status).toBe(201);
    const { token } = (await issued.json()) as { token: string };
    return { Authorization: `Bearer ${token}` };
  }
  const a = await issue("Memory A");
  const b = await issue("Memory B");
  const api = createTestSession(h.app);
  const text = "API Key A prefers green tea";
  const turn = input("key-a-memory", "key-a-run");
  turn.messages[0]!.content = text;
  adapter.setResponses([{ text: "Noted" }]);
  expect(await (await api.json(path, "POST", turn, a)).text()).toContain("RUN_FINISHED");
  const list = async (headers: typeof a) => (await api.request(memories, { headers })).json();
  await expect.poll(() => list(a)).toEqual([{ id: expect.any(String), text }]);
  const [row] = await h.db
    .select()
    .from(schema.agentMemories)
    .where(eq(schema.agentMemories.text, text));
  expect(row!.userId).toBe(h.seeded!.superAdminUserId);
  expect(row!.apiKeyId).not.toBe("");
  expect(await list(b)).toEqual([]);
  expect(await (await alice.request(memories)).json()).not.toContainEqual({ id: row!.id, text });
  const target = memories + "?id=" + row!.id;
  expect((await alice.json(target, "DELETE")).status).toBe(404);
  expect((await api.json(target, "DELETE", undefined, b)).status).toBe(404);
  expect((await api.json(target, "DELETE", undefined, a)).status).toBe(200);
  expect(await list(a)).toEqual([]);
});

it("clears revoked personal and delegated API Key memory scopes atomically", async ({
  onTestFinished,
}) => {
  const adapter = fakeText();
  const h = await createApiTestHarness({ seed: true, agent: { adapter } });
  onTestFinished(() => h.dispose());
  const admin = await h.signIn("admin", "Admin123!");
  const api = createTestSession(h.app);
  async function issue(path: string, name: string) {
    const response = await admin.json(path, "POST", {
      name,
      permissions: [PERMISSIONS.AGENT_CHAT],
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; token: string };
  }
  async function chat(text: string, key?: { id: string; token: string }) {
    const turn = input(crypto.randomUUID(), crypto.randomUUID());
    turn.messages[0]!.content = text;
    adapter.setResponses([{ text: "Noted" }]);
    const response = await (key ? api : admin).json(
      path,
      "POST",
      turn,
      key ? { Authorization: `Bearer ${key.token}` } : undefined,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("RUN_FINISHED");
    await expect
      .poll(() => h.db.$count(schema.agentMemories, eq(schema.agentMemories.text, text)))
      .toBe(1);
  }
  const personalPath = "/api/me/api-keys";
  const a = await issue(personalPath, "Memory A");
  const b = await issue(personalPath, "Memory B");
  await chat("Personal Session memory");
  await chat("Memory A", a);
  await chat("Memory B", b);
  const roleResponse = await admin.json("/api/roles", "POST", {
    code: "memory-agent",
    name: "Memory agent",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.AGENT_CHAT],
  });
  expect(roleResponse.status).toBe(201);
  const role = (await roleResponse.json()) as { id: number };
  const created = await admin.json("/api/service-accounts", "POST", {
    username: "memory-service",
    name: "Memory service",
    email: "memory-service@example.test",
    deptId: h.seeded!.rootDepartment.id,
    roleIds: [role.id],
  });
  expect(created.status).toBe(201);
  const service = (await created.json()) as { id: string };
  const delegatedPath = `/api/users/${service.id}/api-keys`;
  const c = await issue(delegatedPath, "Memory C");
  const d = await issue(delegatedPath, "Memory D");
  await chat("Memory C", c);
  await chat("Memory D", d);
  async function check(key: { id: string }, count: number) {
    expect(await h.db.$count(schema.agentMemories, eq(schema.agentMemories.apiKeyId, key.id))).toBe(
      count,
    );
    expect(
      await h.db.$count(schema.agentMemoryOwners, eq(schema.agentMemoryOwners.apiKeyId, key.id)),
    ).toBe(count);
  }
  expect((await admin.json(`${personalPath}/${a.id}`, "DELETE")).status).toBe(200);
  await check(a, 0);
  await check(b, 1);
  expect((await admin.json(`${delegatedPath}/${c.id}`, "DELETE")).status).toBe(200);
  await check(c, 0);
  await check(d, 1);
  expect(
    (await admin.json(`/api/users/${service.id}/status`, "POST", { banned: true })).status,
  ).toBe(200);
  await check(d, 0);
  await check(b, 1);
  expect(
    await h.db.$count(
      schema.agentMemories,
      eq(schema.agentMemories.text, "Personal Session memory"),
    ),
  ).toBe(1);
});
