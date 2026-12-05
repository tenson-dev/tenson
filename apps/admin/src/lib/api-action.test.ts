import type { QueryKey } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { executeApiAction } from "./api-action";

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
});
