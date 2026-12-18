import { describe, expect, it } from "vitest";

import { buildEpochMsDateRange, buildPhoenixTraceUrl } from "../../src/modules/agent/runs/service";

describe("agent runs service helpers", () => {
  it("builds safe Phoenix trace URLs and ignores invalid or credential-bearing URLs", () => {
    expect(buildPhoenixTraceUrl("https://phoenix.example.com", "abc123")).toBe(
      "https://phoenix.example.com/traces/abc123",
    );
    expect(buildPhoenixTraceUrl("https://phoenix.example.com/v1/traces/", "a/b")).toBe(
      "https://phoenix.example.com/traces/a%2Fb",
    );
    expect(buildPhoenixTraceUrl("https://user:secret@phoenix.example.com", "abc")).toBeNull();
    expect(buildPhoenixTraceUrl("javascript:alert(1)", "abc")).toBeNull();
    expect(buildPhoenixTraceUrl(undefined, "abc")).toBeNull();
    expect(buildPhoenixTraceUrl("https://phoenix.example.com", null)).toBeNull();
  });

  it("handles date-only and ISO timestamp inputs without throwing", () => {
    expect(
      buildEpochMsDateRange({ startAt: "2026-06-16", endAt: "2026-06-16" }, "Asia/Shanghai"),
    ).toBeDefined();
    expect(
      buildEpochMsDateRange(
        { startAt: "2026-06-16T00:00:00Z", endBefore: "2026-06-17T00:00:00Z" },
        "UTC",
      ),
    ).toBeDefined();
    expect(buildEpochMsDateRange({}, "UTC")).toBeUndefined();
  });
});
