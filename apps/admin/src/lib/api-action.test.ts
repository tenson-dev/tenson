import type { QueryKey } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { createIdempotencyKeyTracker, executeApiAction } from "./api-action";

function createTestPorts() {
  const errors: string[] = [];
  const successes: string[] = [];
  const invalidated: QueryKey[] = [];
  return {
    errors,
    successes,
    invalidated,
    ports: {
      notifyError: (message: string) => {
        errors.push(message);
      },
      notifySuccess: (message: string) => {
        successes.push(message);
      },
      invalidateQueryKeys: async (keys: readonly QueryKey[]) => {
        invalidated.push(...keys);
      },
    },
  };
}

describe("executeApiAction", () => {
  it("notifies success, invalidates query keys, and invokes onSuccess on HTTP 2xx", async () => {
    const spy = createTestPorts();
    let seenId: number | undefined;

    const outcome = await executeApiAction(
      async () => ({ response: { ok: true }, data: { id: 42 } }),
      {
        fallbackError: "保存失败",
        successMessage: (data) => `已保存 #${data?.id}`,
        invalidateKeys: [["get", "/api/roles"], ["authz"]],
        onSuccess: (data) => {
          seenId = data?.id;
        },
      },
      spy.ports,
    );

    expect(outcome).toEqual({ ok: true, data: { id: 42 } });
    expect(seenId).toBe(42);
    expect(spy.successes).toEqual(["已保存 #42"]);
    expect(spy.invalidated).toEqual([["get", "/api/roles"], ["authz"]]);
    expect(spy.errors).toEqual([]);
  });

  it("reports server error message on non-OK HTTP responses without invalidating cache", async () => {
    const spy = createTestPorts();

    const outcome = await executeApiAction(
      async () => ({ response: { ok: false }, error: { message: "目标部门超出您的数据范围" } }),
      {
        fallbackError: "移动失败",
        successMessage: "移动成功",
        invalidateKeys: [["get", "/api/departments"]],
      },
      spy.ports,
    );

    expect(outcome).toEqual({ ok: false });
    expect(spy.errors).toEqual(["目标部门超出您的数据范围"]);
    expect(spy.successes).toEqual([]);
    expect(spy.invalidated).toEqual([]);
  });

  it("catches network failures cleanly instead of throwing unhandled promise rejections", async () => {
    const spy = createTestPorts();

    const outcome = await executeApiAction(
      async () => {
        throw new TypeError("Failed to fetch");
      },
      {
        fallbackError: "删除失败",
        invalidateKeys: [["get", "/api/users"]],
      },
      spy.ports,
    );

    expect(outcome).toEqual({ ok: false });
    expect(spy.errors).toEqual(["无法连接服务端，请检查网络后重试"]);
    expect(spy.invalidated).toEqual([]);
  });

  it("does not misreport post-success hook or invalidation errors as network failures", async () => {
    const spy = createTestPorts();

    const outcome = await executeApiAction(
      async () => ({ response: { ok: true }, data: { id: 7 } }),
      {
        fallbackError: "保存失败",
        successMessage: "保存成功",
        invalidateKeys: [["get", "/api/users"]],
        onSuccess: () => {
          throw new Error("Router navigation aborted");
        },
      },
      {
        ...spy.ports,
        invalidateQueryKeys: async () => {
          throw new Error("Query cancelled");
        },
      },
    );

    expect(outcome).toEqual({ ok: true, data: { id: 7 } });
    expect(spy.successes).toEqual(["保存成功"]);
    expect(spy.errors).toEqual([]);
  });

  it("reuses the same Idempotency-Key across network/5xx retries and rotates after 2xx or 4xx", async () => {
    const spy = createTestPorts();
    let seq = 0;
    const tracker = createIdempotencyKeyTracker(() => `idem-key-${++seq}`);
    const seenKeys: string[] = [];

    // 1. Network failure preserves key
    await executeApiAction(
      async ({ idempotencyKey }) => {
        seenKeys.push(idempotencyKey);
        throw new TypeError("Failed to fetch");
      },
      { fallbackError: "提交失败" },
      spy.ports,
      tracker,
    );

    // 2. Retry after network failure reuses idem-key-1; 503 preserves key
    await executeApiAction(
      async ({ idempotencyKey }) => {
        seenKeys.push(idempotencyKey);
        return { response: { ok: false, status: 503 }, error: { message: "服务暂不可用" } };
      },
      { fallbackError: "提交失败" },
      spy.ports,
      tracker,
    );

    // 3. Retry after 503 reuses idem-key-1; 201 clears key
    const okOutcome = await executeApiAction(
      async ({ idempotencyKey }) => {
        seenKeys.push(idempotencyKey);
        return { response: { ok: true, status: 201 }, data: { id: 1 } };
      },
      { fallbackError: "提交失败", successMessage: "成功" },
      spy.ports,
      tracker,
    );
    expect(okOutcome.ok).toBe(true);

    // 4. Next submission allocates fresh idem-key-2; 400 clears key so edited submit rotates to idem-key-3
    await executeApiAction(
      async ({ idempotencyKey }) => {
        seenKeys.push(idempotencyKey);
        return { response: { ok: false, status: 400 }, error: { message: "参数错误" } };
      },
      { fallbackError: "提交失败" },
      spy.ports,
      tracker,
    );

    await executeApiAction(
      async ({ idempotencyKey }) => {
        seenKeys.push(idempotencyKey);
        return { response: { ok: true, status: 201 }, data: { id: 2 } };
      },
      { fallbackError: "提交失败" },
      spy.ports,
      tracker,
    );

    expect(seenKeys).toEqual([
      "idem-key-1",
      "idem-key-1",
      "idem-key-1",
      "idem-key-2",
      "idem-key-3",
    ]);
  });
});
