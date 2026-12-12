import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiActionPorts } from "@/lib/api-action";
import { createConfirmActionController } from "@/lib/confirm-action";

import { bindTestRegionalPreferences } from "../support/regional-preferences";

function createTestPorts(fetchImpl: typeof fetch) {
  const errors: string[] = [];
  const successes: string[] = [];
  const invalidated: unknown[] = [];

  const ports: ApiActionPorts = {
    notifyError: (msg) => errors.push(msg),
    notifySuccess: (msg) => successes.push(msg),
    invalidateQueryKeys: async (keys) => {
      invalidated.push(...keys);
    },
    fetch: fetchImpl,
  };

  return { ports, errors, successes, invalidated };
}

beforeEach(() => bindTestRegionalPreferences());

describe("createConfirmActionController lifecycle invariants", () => {
  it("locks dismissal while pending, blocks double-confirm, and closes on 2xx", async () => {
    let resolveResponse!: (res: Response) => void;
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      markFetchStarted = resolve;
    });
    const seenKeys: string[] = [];

    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const req = input instanceof Request ? input : new Request(input);
      seenKeys.push(req.headers.get("Idempotency-Key") ?? "");
      markFetchStarted();
      return new Promise<Response>((resolve) => {
        resolveResponse = resolve;
      });
    });

    const { ports, successes, invalidated } = createTestPorts(fetchMock);
    const controller = createConfirmActionController<{ id: number; name: string }>(ports, {
      baseUrl: "http://localhost",
    });

    controller.request({ id: 42, name: "华东研发部" });
    expect(controller.getState()).toEqual({
      open: true,
      target: { id: 42, name: "华东研发部" },
      pending: false,
    });

    const firstConfirm = controller.confirm((target, run) =>
      run((api) => api.DELETE("/api/departments/{id}", { params: { path: { id: target.id } } }), {
        fallbackError: "删除部门失败",
        successMessage: `已删除「${target.name}」`,
        invalidateKeys: [["get", "/api/departments"]],
      }),
    );

    // While pending: closing dialog and second confirm click must both be ignored
    expect(controller.getState().pending).toBe(true);
    controller.setOpen(false);
    expect(controller.getState().open).toBe(true);

    const duplicateConfirm = await controller.confirm(() => Promise.resolve(true));
    expect(duplicateConfirm).toBe(false);
    await fetchStarted;
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveResponse(new Response(JSON.stringify({ deleted: true }), { status: 200 }));
    expect(await firstConfirm).toBe(true);

    expect(controller.getState().open).toBe(false);
    expect(controller.getState().pending).toBe(false);
    expect(successes).toEqual(["已删除「华东研发部」"]);
    expect(invalidated).toEqual([["get", "/api/departments"]]);
    expect(seenKeys[0]?.length).toBeGreaterThan(0);
  });

  it("keeps dialog open on 5xx failure and reuses the same Idempotency-Key on retry", async () => {
    const seenKeys: string[] = [];
    let attempt = 0;

    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const req = input instanceof Request ? input : new Request(input);
      seenKeys.push(req.headers.get("Idempotency-Key") ?? "");
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ message: "上游服务繁忙" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const { ports, errors, successes } = createTestPorts(fetchMock);
    const controller = createConfirmActionController<{ id: number }>(ports, {
      baseUrl: "http://localhost",
    });

    controller.request({ id: 9 });

    const runDelete = (
      target: { id: number },
      run: Parameters<typeof controller.confirm>[0] extends (t: never, r: infer R) => unknown
        ? R
        : never,
    ) =>
      run((api) => api.DELETE("/api/configs/{id}", { params: { path: { id: target.id } } }), {
        fallbackError: "删除失败",
        successMessage: "删除成功",
      });

    // Attempt 1 -> 503: dialog stays open for retry
    expect(await controller.confirm(runDelete)).toBe(false);
    expect(controller.getState().open).toBe(true);
    expect(controller.getState().pending).toBe(false);
    expect(errors).toEqual(["上游服务繁忙"]);

    // Attempt 2 -> 200: same Idempotency-Key reused, dialog closes
    expect(await controller.confirm(runDelete)).toBe(true);
    expect(controller.getState().open).toBe(false);
    expect(successes).toEqual(["删除成功"]);
    expect(seenKeys).toHaveLength(2);
    expect(seenKeys[0]).toBe(seenKeys[1]);
  });
});
