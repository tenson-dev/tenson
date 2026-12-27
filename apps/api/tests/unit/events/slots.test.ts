import type { Redis } from "ioredis";
import { assert, expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/infra/observability";
import { createRealtimeEventHub } from "../../../src/modules/events/hub";

it("reports failed SSE lease operations without leaking Redis data or repeating a release", async () => {
  using warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  const command = vi.fn().mockResolvedValueOnce(0).mockRejectedValue(new Error("private"));
  const hub = createRealtimeEventHub({ redis: { eval: command } as unknown as Redis });
  const result = await hub.acquireConnectionSlot("private");
  assert(result.ok);
  await result.slot.renew();
  await result.slot.release();
  await result.slot.release();
  expect(command).toHaveBeenCalledTimes(3);
  expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
    { scope: "sse-hub", operation: "renew" },
    { scope: "sse-hub", operation: "release" },
  ]);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private");
  await hub.close();
});
