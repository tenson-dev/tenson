import { describe, expect, it } from "vitest";

import { formatDateTime, formatRelativeTime } from "./date";

describe("apps/admin date formatting utilities", () => {
  it("formats valid ISO timestamps and falls back to dash for empty or invalid input", () => {
    expect(formatDateTime("2026-12-05T00:00:00.000Z")).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime("not-a-date")).toBe("-");
    expect(formatRelativeTime("2026-12-05T00:00:00.000Z")).toBeTruthy();
    expect(formatRelativeTime(undefined)).toBe("-");
  });
});
