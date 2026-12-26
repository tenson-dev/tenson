import { describe, expect, it } from "vitest";

import { resolveLogTimeWindow } from "../../../src/modules/agent/tools/system-tools";

describe("resolveLogTimeWindow", () => {
  it("converts date-only boundaries using the requester's time zone", () => {
    expect(resolveLogTimeWindow("2026-06-16", "2026-06-16", "Asia/Shanghai")).toEqual({
      startAt: "2026-06-15T16:00:00.000Z",
      endBefore: "2026-06-16T16:00:00.000Z",
    });
    expect(resolveLogTimeWindow("2026-06-16", "2026-06-16", "UTC")).toEqual({
      startAt: "2026-06-16T00:00:00.000Z",
      endBefore: "2026-06-17T00:00:00.000Z",
    });
  });

  it("handles DST transitions accurately", () => {
    expect(resolveLogTimeWindow("2026-03-08", "2026-03-08", "America/New_York")).toEqual({
      startAt: "2026-03-08T05:00:00.000Z",
      endBefore: "2026-03-09T04:00:00.000Z",
    });
  });

  it("preserves explicit ISO datetime instants", () => {
    expect(
      resolveLogTimeWindow("2026-06-16T08:30:00+08:00", "2026-06-16T10:00:00Z", "Asia/Tokyo"),
    ).toEqual({
      startAt: "2026-06-16T08:30:00+08:00",
      endAt: "2026-06-16T10:00:00Z",
    });
  });

  it("rejects impossible calendar dates", () => {
    expect(() => resolveLogTimeWindow("2026-02-31", undefined, "UTC")).toThrow();
  });
});
