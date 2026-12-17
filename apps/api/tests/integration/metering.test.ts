import { schema } from "@workspace/db";
import { DATA_SCOPES, type DataScope, PERMISSIONS } from "@workspace/shared";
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
  h = await createApiTestHarness({ seed: true });
  await h.startWorkers(parseWorkerEnv({ DATABASE_URL: h.databaseUrl, REDIS_URL: h.redisUri }));
});
afterAll(async () => {
  await h?.dispose();
});

it.each([
  ["zh-CN", "月度费用", "正整数"],
  ["en-US", "monthly cost", "positive integer"],
  ["ja-JP", "月額費用", "正の整数"],
])(
  "explains invalid cost metrics and Department IDs separately in %s",
  async (locale, cost, scope) => {
    const operator = await h.signIn("admin", "Admin123!");
    const response = await operator.json(
      path,
      "POST",
      {
        scopeType: "dept",
        scopeId: "*",
        metricCode: "api.requests",
        period: "monthCost",
        limit: 1,
      },
      { "Accept-Language": locale },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      details: expect.arrayContaining([
        expect.objectContaining({ path: ["metricCode"], message: expect.stringContaining(cost) }),
        expect.objectContaining({ path: ["scopeId"], message: expect.stringContaining(scope) }),
      ]),
    });
  },
);

it("shares Bearer quotas across API Keys, leaves Cookie Sessions alone and rolls up only admitted calls", async () => {
  const operator = await h.signIn("admin", "Admin123!");
  async function issue(name: string) {
    const response = await operator.json("/api/me/api-keys", "POST", {
      name,
      expiresAt: "2099-01-01T00:00:00.000Z",
      permissions: [PERMISSIONS.SYSTEM_CONFIG_LIST],
    });
    expect(response.status).toBe(201);
    const key = (await response.json()) as { token: string; id: string };
    return { id: key.id, headers: { Authorization: `Bearer ${key.token}` } };
  }
  const a = await issue("A");
  const b = await issue("B");
  expect((await h.app.request(path, { headers: a.headers })).status).toBe(403);
  await expect.poll(async () => (await h.db.select().from(schema.usageEvents)).length).toBe(1);
  const quota = {
    scopeType: "user",
    scopeId: h.seeded!.superAdminUserId,
    metricCode: "api.requests",
    period: "minute",
    limit: 1,
  };
  const created = await operator.json(path, "POST", quota);
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: number };
  expect((await operator.json(path, "POST", quota)).status).toBe(409);
  const monthly = await operator.json(path, "POST", {
    ...quota,
    scopeType: "dept",
    scopeId: String(h.seeded!.rootDepartment.id),
    period: "month",
    limit: 2,
  });
  expect(monthly.status).toBe(201);
  const request = (key: typeof a) => h.app.request("/api/configs", { headers: key.headers });
  expect((await request(a)).status).toBe(200);
  const denied = await request(b);
  expect(denied.status).toBe(429);
  expect(Number(denied.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await operator.request("/api/configs")).status).toBe(200);
  expect((await operator.json(`${path}/${id}`, "PATCH", { limit: 3 })).status).toBe(200);
  expect((await request(b)).status).toBe(200);
  expect((await request(a)).status).toBe(402);
  expect((await operator.json(`${path}/${id}`, "DELETE")).status).toBe(200);
  await expect
    .poll(async () =>
      (await h.db.select().from(schema.usageEvents)).map((event) => String(event.apiKeyId)).sort(),
    )
    .toEqual([a.id, a.id, b.id].sort());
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
    .toMatchObject([{ day: "2026-01-01", quantity: 2n, costMicroUsd: 18014398509481986n }]);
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
