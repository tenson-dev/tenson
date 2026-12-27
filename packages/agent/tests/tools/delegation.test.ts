import { expect, it, vi } from "vitest";

import { createDelegation, type DelegationOptions } from "../../src/server/tools/delegation";

it("reports a subagent exception while keeping the tool result and trace bounded", async () => {
  const failure = new Error("private provider response");
  const onError = vi.fn();
  const record = vi.fn();
  const child = { id: "child", slug: "child", name: "Child", description: "Read" };
  const options = {
    root: { slug: "parent", delegateAgentSlugs: ["child"] },
    visible: vi.fn().mockResolvedValueOnce([child]).mockRejectedValueOnce(failure),
  } as unknown as DelegationOptions;
  type Args = Parameters<typeof createDelegation>;
  const auth = {} as Args[2];
  const delegation = await createDelegation(
    options,
    {} as Args[1],
    auth,
    undefined,
    record,
    {} as Args[5],
    onError,
  );
  const result = await delegation.tools[0]!.tool.execute!(
    { task: "private task" },
    { context: auth, toolCallId: "call", abortSignal: new AbortController().signal },
  );
  expect(onError).toHaveBeenCalledWith(failure);
  expect(result).toMatchObject({ ok: false, errorCode: "DELEGATION_FAILED" });
  expect(record).toHaveBeenCalledWith([
    expect.objectContaining({ status: "failed", reason: "DELEGATION_FAILED" }),
  ]);
  expect(JSON.stringify([result, record.mock.calls])).not.toContain("private");
});
