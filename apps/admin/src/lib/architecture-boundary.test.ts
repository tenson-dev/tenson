import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

describe("ADR-0001 architecture boundary for apps/admin", () => {
  it("never depends on database or redis packages", () => {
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
