import { expect, it } from "vitest";

import { quietHoursDelay } from "../../../src/modules/notifications/quiet-hours";

it("keeps the start and excludes the end of a daily overnight window", () => {
  const delay = (time: string) =>
    quietHoursDelay(new Date("2026-07-10T" + time + "+08:00"), "Asia/Shanghai", "22:00", "08:00");
  expect(delay("21:59:59")).toBe(0);
  expect(delay("22:00:00")).toBe(36_000_000);
  expect(delay("07:59:59.750")).toBe(250);
  expect(delay("08:00:00")).toBe(0);
});

it("delays to the first non-quiet local minute across skipped and repeated hours", () => {
  const delay = (at: string, end: string) =>
    quietHoursDelay(new Date(at), "America/New_York", "00:30", end);
  expect(delay("2026-03-08T01:30:00-05:00", "03:30")).toBe(3_600_000);
  expect(delay("2026-03-08T01:30:00-05:00", "02:15")).toBe(1_800_000);
  expect(delay("2026-11-01T01:30:00-04:00", "02:00")).toBe(5_400_000);
  expect(delay("2026-11-01T01:30:00-05:00", "02:00")).toBe(1_800_000);
});
