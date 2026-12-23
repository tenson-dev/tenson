import { RedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { createMeter, createQuotaGuard, METRIC_CODES, priceMicroUsd, type Quota } from "../src";

let container: Awaited<ReturnType<RedisContainer["start"]>>;
let redis: Redis;
let guards: ReturnType<typeof createQuotaGuard>[];
const call = { quantity: 1n };

beforeAll(async () => {
  container = await new RedisContainer("redis:7-alpine").start();
  redis = new Redis(container.getConnectionUrl());
  await redis.ping();
  guards = Array.from({ length: 4 }, () => createQuotaGuard(redis, "{test}:"));
}, 120_000);
afterEach(() => {
  vi.useRealTimers();
});
afterAll(async () => {
  await Promise.all(guards?.map((g) => g.close()) ?? []);
  redis?.disconnect();
  await container?.stop();
});

it.each([
  ["minute", 60000],
  ["day", 86400000],
] as const)("slides a %s rather than resetting the whole bucket", async (period, duration) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.UTC(2026, 1, 1);
  vi.setSystemTime(start);
  const consume = () => guards[0]!.consume([{ id: 1, period, limit: 2 }], call);
  expect(await consume()).toEqual({ status: 200 });
  vi.setSystemTime(start + duration - 1000);
  expect(await consume()).toEqual({ status: 200 });
  expect(await consume()).toEqual({ status: 429, retryAfter: 1 });
  vi.setSystemTime(start + duration);
  expect(await consume()).toEqual({ status: 200 });
  expect(await consume()).toEqual({ status: 429, retryAfter: duration / 1000 - 1 });
});

it.each([
  ["minute", 60_000],
  ["day", 86_400_000],
] as const)(
  "settles tokens and reopens the sliding %s only when enough tokens expire",
  async (period, duration) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.UTC(2026, 1, 1);
    vi.setSystemTime(start);
    const quota = { id: 10, period, limit: 10 };
    const admit = () => guards[0]!.consume([{ ...quota, measured: "admission" }], call);
    const settle = (quantity: bigint) =>
      guards[1]!.consume([{ ...quota, measured: "settlement" }], { quantity });
    expect(await admit()).toEqual({ status: 200 });
    expect(await settle(3n)).toEqual({ status: 200 });
    vi.setSystemTime(start + 2000);
    expect(await settle(6n)).toEqual({ status: 200 });
    expect(await admit()).toEqual({ status: 200 });
    vi.setSystemTime(start + 5000);
    expect(await settle(4n)).toEqual({ status: 200 });
    expect(await admit()).toEqual({ status: 429, retryAfter: duration / 1000 - 3 });
    vi.setSystemTime(start + duration);
    expect(await admit()).toEqual({ status: 429, retryAfter: 2 });
    vi.setSystemTime(start + duration + 2000);
    expect(await admit()).toEqual({ status: 200 });
    expect(await settle(6n)).toEqual({ status: 200 });
    expect(await admit()).toEqual({ status: 429, retryAfter: 3 });
  },
);

it("starts a measured window at zero when only expired entries survive the counter", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const guard = guards[0]!;
  const quota: Quota = { id: 11, period: "minute", limit: 5, measured: "settlement" };
  const admit = () => guard.consume([{ ...quota, measured: "admission" }], call);
  await guard.consume([quota], { quantity: 8n });
  vi.setSystemTime(Date.now() + 60_000);
  expect(await redis.del("{test}:points:11:minute:measured")).toBe(1);

  expect(await admit()).toEqual({ status: 200 });
  expect(await guard.consume([quota], { quantity: 4n })).toEqual({ status: 200 });
  expect(await admit()).toEqual({ status: 200 });
  expect(await guard.consume([quota], call)).toEqual({ status: 200 });
  expect(await admit()).toEqual({ status: 429, retryAfter: 60 });
});

it.each(["admission", "settlement"] as const)(
  "rejects a negative measured balance on %s without changing the counter",
  async (measured) => {
    const points = "{test}:points:12:minute:measured";
    await redis.set(points, "-1");
    const quota: Quota = { id: 12, period: "minute", limit: 5, measured };
    await expect(guards[0]!.consume([quota], call)).rejects.toThrow("Invalid quota counter");
    expect(await redis.get(points)).toBe("-1");
  },
);

it("rejects settlement when expired usage exceeds the stored measured balance", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const guard = guards[0]!;
  const quota: Quota = { id: 13, period: "minute", limit: 5, measured: "settlement" };
  await guard.consume([quota], { quantity: 3n });
  vi.setSystemTime(Date.now() + 60_000);
  const points = "{test}:points:13:minute:measured";
  await redis.set(points, "2");

  await expect(guard.consume([quota], call)).rejects.toThrow("Invalid quota counter");
  expect(await redis.get(points)).toBe("2");
});

it("charges exact micro-USD through the last millisecond of a UTC month", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-02-28T23:59:30Z");
  const consume = (costMicroUsd: bigint) =>
    guards[0]!.consume([{ id: 2, period: "monthCost", limit: 100 }], { ...call, costMicroUsd });
  expect(await consume(99n)).toEqual({ status: 200 });
  expect(await consume(2n)).toEqual({ status: 402 });
  expect(await consume(1n)).toEqual({ status: 200 });
  vi.setSystemTime("2026-02-28T23:59:59.999Z");
  expect(await consume(1n)).toEqual({ status: 402 });
  vi.setSystemTime("2026-03-01T00:00:00Z");
  expect(await consume(100n)).toEqual({ status: 200 });
});

it("admits only the available capacity across replicas and never charges other scopes on denial", async () => {
  const global: Quota = { id: 3, period: "month", limit: 11 };
  const responses = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      guards[i % 4]!.consume([global, { id: 4, period: "minute", limit: 10 }], call),
    ),
  );
  expect(responses.filter((r) => r.status === 200)).toHaveLength(10);
  expect(responses.filter((r) => r.status === 429)).toHaveLength(30);
  expect(await guards[1]!.consume([global, { id: 5, period: "minute", limit: 10 }], call)).toEqual({
    status: 200,
  });
  expect(await guards[0]!.consume([global], call)).toEqual({ status: 402 });
});

it("atomically retires expired calls across replicas without spending capacity twice", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.UTC(2026, 1, 1);
  vi.setSystemTime(start);
  const rule: Quota = { id: 6, period: "minute", limit: 3 };
  const burst = async () => {
    const results = await Promise.all(guards.map((guard) => guard.consume([rule], call)));
    return results.filter((result) => result.status === 200).length;
  };
  expect(await burst()).toBe(3);
  vi.setSystemTime(start + 60_000);
  expect(await burst()).toBe(3);
  expect(await burst()).toBe(0);
});

it("retains capacity across UTC months and clamps concurrent credits without refunding calls", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-02-28T23:59:30Z");
  const capacity: Quota = { id: 7, period: "month", limit: 10, capacity: {} };
  const rules: Quota[] = [capacity, { id: 8, period: "day", limit: 1 }];
  const guard = guards[0]!;
  expect(await guard.consume(rules, { quantity: 10n })).toEqual({ status: 200 });
  vi.setSystemTime("2026-03-01T00:00:00Z");
  expect(await guard.consume([capacity], call)).toEqual({ status: 402 });
  await Promise.all(guards.map((replica) => replica.release(rules, { quantity: 3n })));
  expect(await guard.consume(rules, call)).toMatchObject({ status: 429 });
  expect(await guard.consume([capacity], { quantity: 11n })).toEqual({ status: 402 });
  expect(await guard.consume([capacity], { quantity: 10n })).toEqual({ status: 200 });
  await expect(guard.release(rules, { quantity: -1n })).rejects.toThrow(RangeError);
});

it("does not credit a new UTC month for a previous reservation", async () => {
  const rules: Quota[] = [{ id: 9, period: "month", limit: 1 }];
  const guard = guards[0]!;
  expect(await guard.consume(rules, call)).toEqual({ status: 200 });
  await guard.release(rules, { ...call, budgetAt: 0 });
  expect(await guard.consume(rules, call)).toEqual({ status: 402 });
});

it("serializes exact prices and retry identities for queue delivery", async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  const meter = createMeter(send);
  await meter.record({
    userId: "user",
    deptId: 1,
    metricCode: "ai.tokens",
    quantity: 1n,
    costMicroUsd: priceMicroUsd(9007199254740993n, 500000n),
    idempotencyKey: "run",
  });
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      quantity: "1",
      costMicroUsd: "4503599627370497",
      idempotencyKey: "run",
    }),
  );
});

it("scopes METRIC_CODES exclusively to AI metering metrics", () => {
  expect(METRIC_CODES).toEqual(["ai.requests", "ai.tokens", "eval.judge"]);
});
