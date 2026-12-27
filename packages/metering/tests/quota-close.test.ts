import { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { createQuotaGuard } from "../src";

it("disconnects a quota connection only once and gets a fresh one after close", async () => {
  const redis = new Redis({ lazyConnect: true });
  const disconnect = vi.fn();
  const duplicate = vi.spyOn(redis, "duplicate").mockImplementation(
    () =>
      ({
        watch: vi.fn(),
        multi: () => ({ set: vi.fn(), exec: async () => [] }),
        disconnect,
      }) as unknown as Redis,
  );
  const guard = createQuotaGuard(redis, "{test}:");
  const consume = () =>
    guard.consume([{ id: 1, period: "month", limit: 10, capacity: { used: 0n } }], {
      quantity: 1n,
    });

  await consume();
  await Promise.all([guard.close(), guard.close()]);
  expect(disconnect).toHaveBeenCalledTimes(1);
  await consume();
  expect(duplicate).toHaveBeenCalledTimes(2);
  await guard.close();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
