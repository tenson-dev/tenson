import { fakeText } from "@tenson/agent/testing";
import { schema } from "@tenson/db";
import { DATA_SCOPES, type DataScope, PERMISSIONS } from "@tenson/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";

import { parseWorkerEnv } from "../../src/env";
import { applicableQuotas } from "../../src/modules/metering/policies";
import { rollupUsage } from "../../src/modules/metering/rollup";
import { createQuotaService } from "../../src/modules/metering/service";
import { type ApiTestHarness, createApiTestHarness } from "../support/harness";

let h: ApiTestHarness;
const path = "/api/metering/quotas";
const usage = "/api/metering/usage";
const signal = new AbortController().signal;

beforeAll(async () => {
  h = await createApiTestHarness({ seed: true, agent: { adapter: fakeText() } });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => {
  await h?.dispose();
});

it("unmounts /api/metering/* when AI is disabled", async ({ onTestFinished }) => {
  const disabled = await createApiTestHarness({ seed: true });
  onTestFinished(() => disabled.dispose());
  const operator = await disabled.signIn("admin", "Admin123!");
  expect((await operator.request(path)).status).toBe(404);
  expect((await operator.request(usage)).status).toBe(404);
});

it.each(["api.requests", "export.rows", "storage.bytes"] as const)(
  "rejects retired non-AI metric %s in quota and usage validation",
  async (retiredMetric) => {
    const operator = await h.signIn("admin", "Admin123!");
    const createRes = await operator.json(path, "POST", {
      scopeType: "global",
      scopeId: "*",
      metricCode: retiredMetric,
      period: "month",
      limit: 100,
    });
    expect(createRes.status).toBe(400);
    const usageRes = await operator.request(`${usage}?metricCode=${retiredMetric}`);
    expect(usageRes.status).toBe(400);
  },
);

it.each([
  ["zh-CN", "正整数"],
  ["en-US", "positive integer"],
  ["ja-JP", "正の整数"],
])("explains invalid Department IDs in %s", async (locale, scope) => {
  const operator = await h.signIn("admin", "Admin123!");
  const response = await operator.json(
    path,
    "POST",
    {
      scopeType: "dept",
      scopeId: "*",
      metricCode: "ai.requests",
      period: "monthCost",
      limit: 1,
    },
    { "Accept-Language": locale },
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({
    details: expect.arrayContaining([
      expect.objectContaining({ path: ["scopeId"], message: expect.stringContaining(scope) }),
    ]),
  });
});

it("does not meter non-AI Bearer API Key requests while preserving last-used tracking and revocation", async () => {
  const operator = await h.signIn("admin", "Admin123!");
  const issued = await operator.json("/api/me/api-keys", "POST", {
    name: "HotPathKey",
    expiresAt: "2099-01-01T00:00:00.000Z",
    permissions: [PERMISSIONS.SYSTEM_CONFIG_LIST],
  });
  expect(issued.status).toBe(201);
  const key = (await issued.json()) as { token: string; id: string };
  const headers = { Authorization: `Bearer ${key.token}` };

  expect((await h.app.request("/api/configs", { headers })).status).toBe(200);
  expect((await h.app.request("/api/configs", { headers })).status).toBe(200);

  // Zero metering ledger writes occur for non-AI Bearer requests.
  expect(await h.db.select().from(schema.usageEvents)).toHaveLength(0);

  // Last-used tracking still updates cleanly.
  const [stored] = await h.db
    .select({ lastUsedAt: schema.sysApiKeys.lastUsedAt })
    .from(schema.sysApiKeys)
    .where(eq(schema.sysApiKeys.id, key.id));
  expect(stored?.lastUsedAt).not.toBeNull();

  // Revocation is still enforced immediately.
  expect((await operator.json(`/api/me/api-keys/${key.id}`, "DELETE")).status).toBe(200);
  expect((await h.app.request("/api/configs", { headers })).status).toBe(401);
});

it("manages AI quotas, enforces duplicate conflicts, and rolls up daily AI usage", async () => {
  const operator = await h.signIn("admin", "Admin123!");
  const quota = {
    scopeType: "user",
    scopeId: h.seeded!.superAdminUserId,
    metricCode: "ai.requests",
    period: "minute",
    limit: 5,
  };
  const created = await operator.json(path, "POST", quota);
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: number };
  expect((await operator.json(path, "POST", quota)).status).toBe(409);
  expect((await operator.json(`${path}/${id}`, "PATCH", { limit: 10 })).status).toBe(200);
  expect((await operator.json(`${path}/${id}`, "DELETE")).status).toBe(200);

  await h.db.insert(schema.usageEvents).values({
    idempotencyKey: "ai-req-rollup-1",
    metricCode: "ai.requests",
    userId: h.seeded!.superAdminUserId,
    deptId: h.seeded!.rootDepartment.id,
    quantity: 3n,
    costMicroUsd: 0n,
    occurredAt: new Date(),
  });
  const [job] = await h.db
    .select()
    .from(schema.sysJobs)
    .where(eq(schema.sysJobs.handlerKey, "rollup-daily-usage"));
  expect((await operator.json(`/api/monitor/jobs/${job!.id}/run`, "POST")).status).toBe(202);
  await expect
    .poll(async () => (await h.db.select().from(schema.usageDailyRollups))[0]?.quantity)
    .toBe(3n);
  expect(await rollupUsage(h.db, signal)).toBe(0);
  expect(await (await operator.request(usage)).json()).toMatchObject({
    quantity: "3",
    items: [{ deptId: h.seeded!.rootDepartment.id, quantity: "3", costMicroUsd: "0" }],
  });
});

it("deduplicates retried events and adds late arrivals to the original UTC day", async () => {
  const queue = h.jobsModule.queueRegistry.get("metering-ingest")!;
  const event = {
    idempotencyKey: "retry",
    occurredAt: "2026-01-02T00:30:00+02:00",
    metricCode: "eval.judge",
    userId: h.seeded!.superAdminUserId,
    deptId: null,
    quantity: "1",
    estimatedCostMicroUsd: "9007199254740995",
    costMicroUsd: "9007199254740993",
  };
  await queue.add("usage", event);
  const rows = () =>
    h.db
      .select()
      .from(schema.usageDailyRollups)
      .where(eq(schema.usageDailyRollups.metricCode, event.metricCode));
  await expect
    .poll(async () => {
      await rollupUsage(h.db, signal);
      return rows();
    })
    .toMatchObject([{ day: "2026-01-01", quantity: 1n }]);
  await queue.addBulk([
    { name: "usage", data: event },
    { name: "usage", data: { ...event, idempotencyKey: "late" } },
  ]);
  await expect
    .poll(async () => {
      await rollupUsage(h.db, signal);
      return rows();
    })
    .toMatchObject([
      {
        day: "2026-01-01",
        quantity: 2n,
        costMicroUsd: 18014398509481986n,
        estimatedCostMicroUsd: 18014398509481990n,
      },
    ]);
});

it("filters both quotas and totals before grouping and prevents out-of-scope writes", async () => {
  const operator = await h.signIn("admin", "Admin123!");
  const root = h.seeded!.rootDepartment.id;
  const child = (await (
    await operator.json("/api/departments", "POST", { name: "Child", parentId: root })
  ).json()) as { id: number };
  const user = await h.createUser({
    name: "Reader",
    username: "reader",
    password: "Password123!",
    email: "reader@example.test",
    deptId: child.id,
  });
  const actor = await h.authzService.getSnapshot(h.seeded!.superAdminUserId);
  const service = createQuotaService(h.db);
  const query = { metricCode: "ai.tokens", days: 30 } as const;
  const events = [
    { userId: actor.userId, deptId: root, quantity: 1n },
    { userId: user.id, deptId: root, quantity: 2n },
    { userId: user.id, deptId: child.id, quantity: 4n },
  ].map((row, i) => ({
    ...row,
    idempotencyKey: `tokens-${i}`,
    metricCode: query.metricCode,
    costMicroUsd: row.quantity * 100n,
    estimatedCostMicroUsd: row.quantity * 11n,
    occurredAt: new Date(),
  }));
  await h.db.insert(schema.usageEvents).values(events);
  await rollupUsage(h.db, signal);
  const base = {
    metricCode: query.metricCode,
    scopeType: "dept",
    scopeId: String(child.id),
    period: "monthCost",
    limit: 1000,
  } as const;
  const target = await service.create(actor, base);
  const agent = await service.create(actor, { ...base, scopeType: "agent", scopeId: "assistant" });
  const global = await service.create(actor, { ...base, scopeType: "global", scopeId: "*" });
  const [matches] = await h.db
    .select({
      quotas: applicableQuotas({
        userId: user.id,
        deptId: child.id,
        agentId: "assistant",
        metricCode: query.metricCode,
      }),
    })
    .from(schema.sysUsers)
    .where(eq(schema.sysUsers.id, user.id));
  expect(matches!.quotas.map((row) => row.id).sort((a, b) => a - b)).toEqual([
    target.id,
    agent.id,
    global.id,
  ]);
  const scoped = (dataScope?: DataScope) => ({
    ...actor,
    isSuperAdmin: false,
    dataScopes: dataScope
      ? [{ dataScope, customDeptIds: [child.id], roleId: 1, roleCode: "reader" }]
      : [],
  });
  for (const [scope, quantity, policies] of [
    [DATA_SCOPES.ALL, 7, 3],
    [DATA_SCOPES.CUSTOM, 4, 1],
    [DATA_SCOPES.DEPT, 3, 0],
    [DATA_SCOPES.DEPT_AND_CHILD, 7, 1],
    [DATA_SCOPES.SELF, 1, 0],
    [undefined, 0, 0],
  ] as const) {
    const reader = scoped(scope);
    expect(await service.usage(reader, query)).toMatchObject({
      quantity: String(quantity),
      costMicroUsd: String(quantity * 100),
    });
    const costs = await service.usage(reader, { days: 30, metricCode: "estimatedCost" });
    expect(costs.estimatedCostMicroUsd).toBe(String(quantity * 11));
    if (scope === DATA_SCOPES.CUSTOM)
      expect(costs.items).toMatchObject([
        {
          deptId: child.id,
          estimatedCostMicroUsd: "44",
          dailyEstimatedCostMicroUsd: { [costs.throughDay]: "44" },
        },
      ]);
    const result = await service.list(reader, {
      page: 1,
      pageSize: 10,
      metricCode: query.metricCode,
    });
    expect(result.total).toBe(policies);
    expect(result.items.map((item) => item.id)).toEqual(
      [global.id, agent.id, target.id].slice(3 - policies),
    );
  }
  const reader = scoped(DATA_SCOPES.DEPT);
  await expect(service.change(reader, target.id, null)).rejects.toMatchObject({ status: 404 });
  await expect(service.change(reader, target.id, 5)).rejects.toMatchObject({ status: 404 });
  await expect(service.create(reader, { ...base, period: "month" })).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    service.create(reader, { ...base, scopeType: "global", scopeId: "*" }),
  ).rejects.toMatchObject({ status: 403 });
  expect(await service.targets(reader, "dept")).toEqual([
    { id: String(root), name: actor.deptName },
  ]);
});
