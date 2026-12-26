import { createFormatter } from "use-intl/core";
import { describe, expect, it } from "vitest";

import {
  createAdminFormat,
  resolveServerRefreshInterval,
  SERVER_REFRESH_INTERVAL_OPTIONS,
} from "@/lib/i18n/format";

const { formatBytes, formatDuration, formatTtl } = createAdminFormat(
  createFormatter({ locale: "zh-CN" }).number,
  { expired: "已过期", neverExpires: "永不过期" },
);

describe("telemetry formatters and server refresh policy", () => {
  it("formats byte sizes cleanly and guards invalid/non-positive values", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-512)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.00 KB");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatBytes(1024 * 1024 * 2.5)).toBe("2.50 MB");
    expect(formatBytes(1024 ** 3)).toBe("1.00 GB");
    expect(formatBytes(1024 ** 4)).toBe("1.00 TB");
  });

  it("formats durations cleanly across seconds, minutes, hours, and days without fractional drift", () => {
    expect(formatDuration(0)).toBe("0秒");
    expect(formatDuration(-10)).toBe("0秒");
    expect(formatDuration(Number.NaN)).toBe("0秒");
    expect(formatDuration(45.9)).toBe("45秒");
    expect(formatDuration(125.7)).toBe("2分钟 5秒");
    expect(formatDuration(3_665)).toBe("1小时 1分钟");
    expect(formatDuration(90_060)).toBe("1天 1小时 1分钟");
  });

  it("formats Redis TTL semantics including persistent (-1) and missing/expired (-2)", () => {
    expect(formatTtl(-1)).toBe("永不过期");
    expect(formatTtl(-2)).toBe("已过期");
    expect(formatTtl(Number.NaN)).toBe("已过期");
    expect(formatTtl(0)).toBe("0秒");
    expect(formatTtl(42.8)).toBe("42秒");
    expect(formatTtl(125)).toBe("2分钟 5秒");
    expect(formatTtl(7_260)).toBe("2小时 1分钟");
  });

  it("localizes duration units and number grouping", () => {
    const format = createAdminFormat(createFormatter({ locale: "en-US" }).number, {
      expired: "Expired",
      neverExpires: "Never expires",
    });
    expect(format.formatDuration(125)).toBe("2 min 5 sec");
    expect(format.formatTtl(-1)).toBe("Never expires");
    expect(format.formatNumber(12500)).toBe("12,500");
  });

  it("maps controllable auto-refresh interval options cleanly to TanStack Query refetchInterval", () => {
    expect(SERVER_REFRESH_INTERVAL_OPTIONS.map((o) => o.value)).toEqual([0, 5_000, 10_000, 30_000]);
    expect(resolveServerRefreshInterval(0)).toBe(false);
    expect(resolveServerRefreshInterval(5_000)).toBe(5_000);
    expect(resolveServerRefreshInterval(10_000)).toBe(10_000);
    expect(resolveServerRefreshInterval(30_000)).toBe(30_000);
    expect(resolveServerRefreshInterval(999)).toBe(false);
    expect(resolveServerRefreshInterval(-1)).toBe(false);
  });
});
