import { describe, expect, it } from "vitest";

import { formatDateTime, toLocalDateInputValue, toLocalDayBoundaryIso } from "./date";

describe("date utilities & local day boundary codec", () => {
  it("formats valid timestamps and falls back to '-' on invalid or empty input", () => {
    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime(undefined)).toBe("-");
    expect(formatDateTime("not-a-date")).toBe("-");
    expect(formatDateTime("2026-12-06T00:00:00.000Z", "yyyy")).toBe("2026");
  });

  it("round-trips local YYYY-MM-DD day boundaries cleanly", () => {
    const startIso = toLocalDayBoundaryIso("2026-12-06", "start");
    const endIso = toLocalDayBoundaryIso("2026-12-06", "end");

    expect(startIso).toBeDefined();
    expect(endIso).toBeDefined();
    expect(toLocalDateInputValue(startIso)).toBe("2026-12-06");
    expect(toLocalDateInputValue(endIso)).toBe("2026-12-06");

    const startMs = Date.parse(startIso!);
    const endMs = Date.parse(endIso!);
    expect(endMs - startMs).toBe(24 * 60 * 60 * 1000 - 1);
  });

  it("rejects malformed and non-existent calendar dates safely", () => {
    expect(toLocalDayBoundaryIso("", "start")).toBeUndefined();
    expect(toLocalDayBoundaryIso("2026-13-01", "start")).toBeUndefined();
    expect(toLocalDayBoundaryIso("2026-02-30", "end")).toBeUndefined();
    expect(toLocalDayBoundaryIso("2026-2-5", "start")).toBeUndefined();
    expect(toLocalDayBoundaryIso("2026/12/06", "start")).toBeUndefined();
    expect(toLocalDateInputValue(undefined)).toBe("");
    expect(toLocalDateInputValue("invalid-iso")).toBe("");
  });
});
