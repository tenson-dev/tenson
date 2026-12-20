import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";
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
