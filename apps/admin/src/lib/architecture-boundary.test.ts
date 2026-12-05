import { readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function listSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = resolve(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...listSourceFiles(fullPath));
    } else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("ADR-0001 & ADR-0003 architecture boundary for apps/admin", () => {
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

  it("never imports server-only auth, database, or redis modules in apps/admin/src", () => {
    const srcDir = resolve(import.meta.dirname, "..");
    const forbiddenImport =
      /(?:from|import)\s+["'](?:@workspace\/auth\/server|@workspace\/db|pg|ioredis|better-auth\/adapters)(?:\/|["'])/;

    for (const filePath of listSourceFiles(srcDir)) {
      if (filePath.endsWith(".test.ts") || filePath.endsWith(".test.tsx")) {
        continue;
      }
      const source = readFileSync(filePath, "utf8");
      expect(source, `Forbidden server import detected in ${filePath}`).not.toMatch(
        forbiddenImport,
      );
    }
  });

  it("enforces strict ./server and ./client split on @workspace/auth with no default export", () => {
    const authPkgPath = resolve(import.meta.dirname, "../../../../packages/auth/package.json");
    const authPkg = JSON.parse(readFileSync(authPkgPath, "utf8")) as {
      exports?: Record<string, unknown>;
    };

    expect(authPkg.exports?.["."]).toBeUndefined();
    expect(authPkg.exports?.["./server"]).toBeDefined();
    expect(authPkg.exports?.["./client"]).toBeDefined();
  });
});
