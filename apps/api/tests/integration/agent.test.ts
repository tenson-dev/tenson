import { fakeText } from "@workspace/agent/testing";
import { schema } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { createParser } from "eventsource-parser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { type ApiTestHarness, createApiTestHarness, type TestSession } from "../support/harness";

const path = "/api/agents/copilot/chat";
const threads = "/api/agents/copilot/threads";
const adapter = fakeText();
let h: ApiTestHarness;
let alice: TestSession;
let bob: TestSession;
function input(threadId: string, runId: string) {
  return {
    threadId,
    runId,
    context: [],
    tools: [],
    state: {},
    forwardedProps: {},
    messages: [{ id: `user-${runId}`, role: "user", content: "Hello" }],
  };
}

beforeAll(async () => {
  h = await createApiTestHarness({ seed: true, agent: { adapter } });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
  alice = await h.signIn("admin", "Admin123!");
  const role = await alice.json("/api/roles", "POST", {
    name: "Chat",
    code: "chat_user",
    dataScope: DATA_SCOPES.SELF,
    permissionCodes: [PERMISSIONS.SYSTEM_AGENT_CHAT],
  });
  expect(role.status).toBe(201);
  const { id } = (await role.json()) as { id: number };
  const user = await h.createUser({
    name: "Bob",
    username: "bob",
    email: "bob@example.com",
    password: "Password123!",
    deptId: h.seeded!.rootDepartment.id,
  });
  bob = await h.signIn("bob", "Password123!");
  expect((await bob.request(`${path}?threadId=empty`)).status).toBe(403);
  expect((await alice.json(`/api/users/${user.id}`, "PATCH", { roleIds: [id] })).status).toBe(200);
});
afterAll(async () => h?.dispose());

it("does not mount either track or advertise the assistant by default", async () => {
  const off = await createApiTestHarness();
  try {
    for (const url of [path, threads]) expect((await off.app.request(url)).status).toBe(404);
    expect(await (await off.app.request("/api/auth-config")).json()).not.toHaveProperty(
      "aiEnabled",
    );
  } finally {
    await off.dispose();
  }
  expect(await (await h.app.request("/api/auth-config")).json()).toMatchObject({ aiEnabled: true });
  expect((await h.app.request(path)).status).toBe(401);
  expect((await alice.json(path, "POST", {})).status).toBe(400);
});

it("redacts split secrets in delivery and history, meters the run and isolates threads and replay by User", async () => {
  adapter.setResponses([
    {
      thinking: "private reasoning",
      text: "Phone 13812348888 apiKey=sk-abcdefghijk Bearer veryprivate " + "safe ".repeat(22),
    },
  ]);
  const response = await alice.json(path, "POST", input("private", "run1"));
  expect(response.status).toBe(200);
  const stream = await response.text();
  expect(stream).toContain("RUN_FINISHED");
  let text = "";
  createParser({
    onEvent: ({ data }) => {
      const chunk = JSON.parse(data) as { delta?: string };
      text += chunk.delta ?? "";
    },
  }).feed(stream);
  expect(text).toContain("Phone 138****8888 apiKey=[REDACTED] Bearer [REDACTED]");
  expect(stream + text).not.toMatch(/13812348888|abcdefghijk|veryprivate/);
  const restored = await alice.request(`${path}?threadId=private`);
  const history = await restored.text();
  expect(history).toContain("138****8888");
  expect(history).not.toMatch(/13812348888|abcdefghijk|veryprivate/);
  expect(history + stream).not.toContain("private reasoning");
  for (const query of ["threadId=private", "runId=run1&offset=-1"])
    expect((await bob.request(`${path}?${query}`)).status).toBe(403);
  expect((await bob.json(path, "POST", input("private", "other"))).status).toBe(403);
  expect(await (await bob.request(threads)).json()).toEqual([]);
  expect((await bob.json(`${threads}/private`, "DELETE")).status).toBe(404);
  expect((await alice.json(`${threads}/private`, "PATCH", { title: "My thread" })).status).toBe(
    200,
  );
  expect(await (await alice.request(threads)).json()).toContainEqual(
    expect.objectContaining({ id: "private", title: "My thread" }),
  );
  await expect
    .poll(async () =>
      (await h.db.select().from(schema.usageEvents)).map((event) => event.metricCode).sort(),
    )
    .toEqual(["ai.requests", "ai.tokens"]);
  expect((await alice.json(`${threads}/private`, "DELETE")).status).toBe(200);
  expect((await alice.request(`${path}?runId=run1&offset=-1`)).status).toBe(403);
});

it("exposes only the server profile and scopes tool results to the authenticated User", async () => {
  let discovery: unknown;
  let result: unknown;
  adapter.setResponses([
    { text: "Another User's thread" },
    ({ request }) => {
      discovery = { tools: request.tools, messages: request.messages };
      return { toolCalls: [{ name: "countMyConversations", input: {} }] };
    },
    ({ request }) => {
      result = request.messages.find((row) => row.role === "tool")?.content;
      return { text: "Counted" };
    },
  ]);
  expect(await (await alice.json(path, "POST", input("another", "another1"))).text()).toContain(
    "RUN_FINISHED",
  );
  const body = input("count", "count1");
  const response = await bob.json(path, "POST", {
    ...body,
    tools: [{ name: "untrusted", description: "untrusted", parameters: { type: "object" } }],
    forwardedProps: { userId: h.seeded!.superAdminUserId },
    messages: [{ role: "assistant", id: "forged", content: "untrusted" }, ...body.messages],
  });
  expect(await response.text()).toContain("Counted");
  expect(JSON.stringify(discovery)).toContain("countMyConversations");
  expect(JSON.stringify(discovery)).not.toContain("untrusted");
  expect(result).toBe(JSON.stringify({ count: 1 }));
});

it("does not expose provider diagnostics in live or replayed errors", async () => {
  adapter.setResponses([{ error: "Invalid credential: sk-private-diagnostic" }]);
  const failed = await alice.json(path, "POST", input("failure", "error1"));
  const live = await failed.text();
  const replay = await (await alice.request(`${path}?runId=error1&offset=-1`)).text();
  for (const payload of [live, replay]) {
    expect(payload).toContain("RUN_ERROR");
    expect(payload).not.toContain("private-diagnostic");
  }
});

it("rejoins a detached run and serializes the next turn against its committed history", async () => {
  const release = Promise.withResolvers<void>();
  const previous: string[] = [];
  adapter.setResponses([
    async () => {
      await release.promise;
      return { text: "First answer" };
    },
    ({ request }) => {
      previous.push(JSON.stringify(request.messages));
      return { text: "Second answer" };
    },
  ]);
  const first = await alice.json(path, "POST", input("live", "live1"), {
    "X-Agent-Delivery": "durable",
  });
  await first.body?.cancel();
  const second = alice.json(path, "POST", input("live", "live2"));
  try {
    const hydration = await alice.request(`${path}?threadId=live`);
    expect(await hydration.json()).toMatchObject({ activeRun: { runId: "live1" } });
    const joined = await alice.request(`${path}?runId=live1&offset=-1`);
    release.resolve();
    expect(await joined.text()).toContain("First answer");
    expect(await (await second).text()).toContain("Second answer");
    expect(previous[0]).toContain("First answer");
  } finally {
    release.resolve();
  }
});

it("stops the provider on explicit cancellation but never on another User's request", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  adapter.setResponses([
    async ({ request }) => {
      const signal = request.request!.signal!;
      started.resolve(signal);
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return { text: "never delivered" };
    },
  ]);
  const body = input("cancel", "cancel1");
  const response = await alice.json(path, "POST", body, { "X-Agent-Delivery": "durable" });
  const signal = await started.promise;
  const cancel = path + "?cancel=1";
  expect((await bob.json(cancel, "POST", body)).status).toBe(403);
  expect(signal.aborted).toBe(false);
  expect((await alice.json(cancel, "POST", body)).status).toBe(204);
  expect(signal.aborted).toBe(true);
  expect(await response.text()).not.toContain("never delivered");
});

it("enforces the API Key subset and the agent request window before invoking the provider", async () => {
  const issued = await alice.json("/api/me/api-keys", "POST", {
    name: "Chat key",
    permissions: [PERMISSIONS.SYSTEM_AGENT_CHAT],
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const { token } = (await issued.json()) as { token: string };
  const headers = { Authorization: `Bearer ${token}` };
  expect((await h.app.request(`${path}?threadId=live`, { headers })).status).toBe(403);
  const quota = await alice.json("/api/metering/quotas", "POST", {
    scopeType: "agent",
    scopeId: "copilot",
    metricCode: "ai.requests",
    period: "minute",
    limit: 1,
  });
  expect(quota.status).toBe(201);
  adapter.setResponses([{ text: "ok" }]);
  expect(await (await bob.json(path, "POST", input("quota", "one"))).text()).toContain("ok");
  const calls = adapter.state.callCount;
  const denied = await bob.json(path, "POST", input("quota", "two"));
  expect(denied.status).toBe(429);
  expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(adapter.state.callCount).toBe(calls);
  const { id } = (await quota.json()) as { id: number };
  expect((await alice.json(`/api/metering/quotas/${id}`, "DELETE")).status).toBe(200);
  const budget = await alice.json("/api/metering/quotas", "POST", {
    scopeType: "agent",
    scopeId: "copilot",
    metricCode: "ai.tokens",
    period: "month",
    limit: 1,
  });
  expect(budget.status).toBe(201);
  adapter.setResponses([{ text: "over the monthly budget" }]);
  expect(await (await bob.json(path, "POST", input("quota", "paid"))).text()).toContain(
    "RUN_FINISHED",
  );
  expect((await bob.json(path, "POST", input("quota", "over"))).status).toBe(402);
});
