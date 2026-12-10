import type { Database } from "@workspace/db";
import { LOG_RETENTION_CONFIGS, LOG_RETENTION_DAYS_RANGE } from "@workspace/shared";
import { describe, expect, it, vi } from "vitest";

import { createConfigRuntimeReader } from "./service";

const options = { key: LOG_RETENTION_CONFIGS.audit.key, ...LOG_RETENTION_DAYS_RANGE };

function readerWithConfigValue(configValue: string | null) {
  const limit = vi.fn().mockResolvedValue(configValue === null ? [] : [{ configValue }]);
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit }) }) }),
  } as unknown as Database;
  return createConfigRuntimeReader({ db });
}

describe("strict System Config integer reads", () => {
  it.each([
    ["0", 0],
    ["0030", 30],
    ["3650", 3650],
  ])("reads the exact bounded decimal integer %s", async (raw, value) => {
    await expect(readerWithConfigValue(raw).getStrictInt(options)).resolves.toEqual({
      source: "config",
      value,
    });
  });

  it.each(["", "never", "30d", "-1", "30.0", " 30", "30\n", "+30", "30e0", "3651"])(
    "reports an invalid config for %j",
    async (raw) => {
      await expect(readerWithConfigValue(raw).getStrictInt(options)).resolves.toEqual({
        source: "invalid",
      });
    },
  );

  it("reports a missing config separately", async () => {
    await expect(readerWithConfigValue(null).getStrictInt(options)).resolves.toEqual({
      source: "missing",
    });
  });
});
