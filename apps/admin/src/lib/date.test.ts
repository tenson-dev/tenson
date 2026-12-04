import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { formatDateTime, formatRelativeTime } from "./date";

describe("apps/admin utilities and architecture boundary", () => {
  it("formats valid ISO timestamps and falls back to dash for empty or invalid input", () => {
    expect(formatDateTime("2026-12-05T00:00:00.000Z")).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
    expect(formatDateTime(null)).toBe("-");
    expect(formatDateTime("not-a-date")).toBe("-");
    expect(formatRelativeTime("2026-12-05T00:00:00.000Z")).toBeTruthy();
    expect(formatRelativeTime(undefined)).toBe("-");
  });

  it("enforces ADR-0001 boundary: apps/admin never depends on database or redis packages", () => {
    const pkgPath = resolve(import.meta.dirname, "../../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = {
      ...pkg.dependencies,
      ...pkg.devDependencies,
    };

    expect(allDeps["@workspace/db"]).toBeUndefined();
    expect(allDeps.pg).toBeUndefined();
    expect(allDeps.ioredis).toBeUndefined();
  });
});
