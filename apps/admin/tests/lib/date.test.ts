import { describe, expect, it } from "vitest";

import {
  DATE_TIME_INPUT_PATTERN,
  formatDateTime,
  parseDateTimeInput,
  toLocalDateInputValue,
  toLocalDayBoundaryIso,
} from "@/lib/i18n/date";

describe("regional date and Time Zone presentation", () => {
  it("formats the same instant in the active Locale and Time Zone", () => {
    const date = "2026-12-06T00:30:00.000Z";
    const newYork = { locale: "en-US" as const, timezone: "America/New_York" };
    const tokyo = { locale: "ja-JP" as const, timezone: "Asia/Tokyo" };
    expect(formatDateTime(date, newYork, "yyyy-MM-dd HH:mm")).toBe("2026-12-05 19:30");
    expect(formatDateTime(date, tokyo, "yyyy-MM-dd HH:mm")).toBe("2026-12-06 09:30");
    expect(formatDateTime(date, newYork, "eeee")).toBe("Saturday");
    expect(formatDateTime(date, tokyo, "eeee")).toBe("日曜日");
    expect(formatDateTime(null, newYork)).toBe("-");
    expect(formatDateTime(undefined, newYork)).toBe("-");
    expect(formatDateTime("invalid", newYork)).toBe("-");
  });

  it.each([
    ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z", 23],
    ["2026-11-01", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", 25],
  ])("uses the entire %s local day across a DST transition", (localDate, start, end, hours) => {
    const timezone = "America/New_York";
    expect(toLocalDayBoundaryIso(localDate, "start", timezone)).toBe(start);
    expect(toLocalDayBoundaryIso(localDate, "end", timezone)).toBe(end);
    expect((Date.parse(end) - Date.parse(start)) / 3_600_000).toBe(hours);
    expect(toLocalDateInputValue(start, timezone)).toBe(localDate);
    expect(toLocalDateInputValue(new Date(Date.parse(end) - 1), timezone)).toBe(localDate);
  });

  it("formats both instants in the repeated DST hour as the same editable wall time", () => {
    const preferences = { locale: "en-US" as const, timezone: "America/New_York" };
    const first = "2025-11-02T05:30:00.000Z";
    const second = "2025-11-02T06:30:00.000Z";
    expect(formatDateTime(first, preferences, DATE_TIME_INPUT_PATTERN)).toBe("2025-11-02T01:30:00");
    expect(formatDateTime(second, preferences, DATE_TIME_INPUT_PATTERN)).toBe(
      "2025-11-02T01:30:00",
    );
    expect(parseDateTimeInput("2025-11-02T02:30:00", preferences.timezone)).toBe(
      "2025-11-02T07:30:00.000Z",
    );
    expect(parseDateTimeInput("", preferences.timezone)).toBeNull();
  });

  it("validates date-only filter inputs without relying on the process Time Zone", () => {
    const timezone = "Asia/Shanghai";
    expect(toLocalDayBoundaryIso("2026-12-06", "start", timezone)).toBe("2026-12-05T16:00:00.000Z");
    expect(toLocalDayBoundaryIso("2026-12-06", "end", timezone)).toBe("2026-12-06T16:00:00.000Z");
    for (const invalid of ["", "2026-13-01", "2026-02-30", "2026-2-5", "2026/12/06"]) {
      expect(toLocalDayBoundaryIso(invalid, "start", timezone)).toBeUndefined();
    }
    expect(toLocalDateInputValue(undefined, timezone)).toBe("");
    expect(toLocalDateInputValue("invalid", timezone)).toBe("");
  });
});
