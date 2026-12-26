import type { QueryKey } from "@tanstack/react-query";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createIdempotencyKeyTracker,
  createIdempotentApiClient,
  executeApiAction,
} from "@/lib/api/api-action";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

function createTestPorts(overrides: { fetch?: typeof fetch; isMounted?: () => boolean } = {}) {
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
      ...(overrides.fetch ? { fetch: overrides.fetch } : {}),
      ...(overrides.isMounted ? { isMounted: overrides.isMounted } : {}),
    },
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

beforeEach(() => bindTestRegionalPreferences());

describe("Admin Mutation Executor (api-action)", () => {
  it("notifies success, invalidates query keys, and invokes onSuccess on HTTP 2xx", async () => {
    const spy = createTestPorts();
    let seenId: number | undefined;

    const outcome = await executeApiAction(
      async () => ({ response: { ok: true, status: 200 }, data: { id: 42 } }),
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

  it("reports server error message (and expands validation details) on non-OK HTTP responses without invalidating cache", async () => {
    const spy = createTestPorts();

    const outcome = await executeApiAction(
      async () => ({
        response: { ok: false, status: 403 },
        error: { message: "目标部门超出您的数据范围" },
      }),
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

    const validationSpy = createTestPorts();
    await executeApiAction(
      async () => ({
        response: { ok: false, status: 400 },
        error: {
          message: "Request validation failed",
          details: [
            { path: ["username"], message: "用户名仅允许字母、数字、下划线、点或连字符" },
            { path: ["password"], message: "初始密码至少 8 位" },
          ],
        },
      }),
      { fallbackError: "创建失败" },
      validationSpy.ports,
    );

    expect(validationSpy.errors).toEqual([
      "用户名仅允许字母、数字、下划线、点或连字符；初始密码至少 8 位",
    ]);
  });

  it("catches network failures cleanly and skips onSuccess when unmounted", async () => {
    const spy = createTestPorts();

    const failed = await executeApiAction(
      async () => {
        throw new TypeError("Failed to fetch");
      },
      {
        fallbackError: "删除失败",
        invalidateKeys: [["get", "/api/users"]],
      },
      spy.ports,
    );

    expect(failed).toEqual({ ok: false });
    expect(spy.errors).toEqual(["无法连接服务端，请检查网络后重试"]);
    expect(spy.invalidated).toEqual([]);

    // Unmounted caller suppresses onSuccess while still invalidating cache and showing toast
    let onSuccessCalled = false;
    const unmountedSpy = createTestPorts({ isMounted: () => false });
    const committed = await executeApiAction(
      async () => ({ response: { ok: true, status: 200 }, data: { id: 9 } }),
      {
        fallbackError: "保存失败",
        successMessage: "保存成功",
        invalidateKeys: [["get", "/api/users"]],
        onSuccess: () => {
          onSuccessCalled = true;
        },
      },
      unmountedSpy.ports,
    );

    expect(committed).toEqual({ ok: true, data: { id: 9 } });
    expect(onSuccessCalled).toBe(false);
    expect(unmountedSpy.successes).toEqual(["保存成功"]);
    expect(unmountedSpy.invalidated).toEqual([["get", "/api/users"]]);
  });

  it("does not misreport post-success hook or invalidation errors as network failures", async () => {
    const spy = createTestPorts();

    const outcome = await executeApiAction(
      async () => ({ response: { ok: true, status: 200 }, data: { id: 7 } }),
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

  it("automatically injects Idempotency-Key through the HTTP adapter, reuses on transient retries, and rotates when target or payload changes", async () => {
    let seq = 0;
    const tracker = createIdempotencyKeyTracker(() => `idem-key-${++seq}`);
    const seenKeys: Array<string | null> = [];
    const responses: Array<() => Promise<Response>> = [
      // 1. POST /api/configs (payload A) -> network failure -> keep idem-key-1
      async () => {
        throw new TypeError("Failed to fetch");
      },
      // 2. Retry identical POST /api/configs (payload A) -> 503 -> reuse idem-key-1
      async () => jsonResponse({ message: "服务暂不可用" }, 503),
      // 3. Switch target/payload to payload B -> MUST rotate immediately to idem-key-2 even after 503!
      async () => jsonResponse({ id: 2, configKey: "b" }, 201),
      // 4. DELETE /api/configs/2 -> fresh idem-key-3 (400 clears key)
      async () => jsonResponse({ message: "冲突" }, 400),
      // 5. Retry DELETE /api/configs/2 after 400 -> fresh idem-key-4
      async () => jsonResponse({ deleted: true, id: 2 }, 200),
    ];

    let callIndex = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const req = input instanceof Request ? input : new Request(input);
      seenKeys.push(req.headers.get("Idempotency-Key"));
      const responder = responses[callIndex++]!;
      return responder();
    };

    const scopedClient = createIdempotentApiClient(tracker, fakeFetch, {
      baseUrl: "http://localhost:3000",
    });
    const spy = createTestPorts({ fetch: fakeFetch });

    const payloadA = {
      configKey: "demo.a",
      name: "A",
      configValue: "1",
      isBuiltin: false,
      remark: null,
    };
    const payloadB = {
      configKey: "demo.b",
      name: "B",
      configValue: "2",
      isBuiltin: false,
      remark: null,
    };

    // 1. Network disconnect on payloadA
    await executeApiAction(
      (api) => api.POST("/api/configs", { body: payloadA }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );

    // 2. Retry payloadA -> 503
    await executeApiAction(
      (api) => api.POST("/api/configs", { body: payloadA }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );

    // 3. Different payloadB on shared hook -> rotates key!
    const okB = await executeApiAction(
      (api) => api.POST("/api/configs", { body: payloadB }),
      { fallbackError: "失败", successMessage: "创建成功" },
      spy.ports,
      tracker,
      scopedClient,
    );
    expect(okB.ok).toBe(true);

    // 4. DELETE /api/configs/2 -> 400
    await executeApiAction(
      (api) => api.DELETE("/api/configs/{id}", { params: { path: { id: 2 } } }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );

    // 5. Retry DELETE /api/configs/2 -> rotates after 400 -> 200
    const okDel = await executeApiAction(
      (api) => api.DELETE("/api/configs/{id}", { params: { path: { id: 2 } } }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );
    expect(okDel.ok).toBe(true);

    expect(seenKeys).toEqual([
      "idem-key-1",
      "idem-key-1",
      "idem-key-2",
      "idem-key-3",
      "idem-key-4",
    ]);
  });

  it("preserves Idempotency-Key across 409 Idempotency-In-Flight retries while rotating on business 409", async () => {
    let seq = 0;
    const tracker = createIdempotencyKeyTracker(() => `idem-key-${++seq}`);
    const seenKeys: Array<string | null> = [];
    const responses: Array<() => Promise<Response>> = [
      async () =>
        jsonResponse({ message: "相同请求正在处理中" }, 409, { "Idempotency-In-Flight": "true" }),
      async () => jsonResponse({ message: "业务唯一键冲突" }, 409),
      async () => jsonResponse({ id: 3, configKey: "c" }, 201),
    ];

    let callIndex = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const req = input instanceof Request ? input : new Request(input);
      seenKeys.push(req.headers.get("Idempotency-Key"));
      return responses[callIndex++]!();
    };

    const scopedClient = createIdempotentApiClient(tracker, fakeFetch, {
      baseUrl: "http://localhost:3000",
    });
    const spy = createTestPorts({ fetch: fakeFetch });
    const body = {
      configKey: "demo.c",
      name: "C",
      configValue: "3",
      isBuiltin: false,
      remark: null,
    };

    await executeApiAction(
      (api) => api.POST("/api/configs", { body }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );
    await executeApiAction(
      (api) => api.POST("/api/configs", { body }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );
    await executeApiAction(
      (api) => api.POST("/api/configs", { body }),
      { fallbackError: "失败" },
      spy.ports,
      tracker,
      scopedClient,
    );

    expect(seenKeys).toEqual(["idem-key-1", "idem-key-1", "idem-key-2"]);
  });
});
