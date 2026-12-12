import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const WEB_ROOT = path.resolve(import.meta.dirname, "../..");
const SRC_DIR = path.join(WEB_ROOT, "src");

describe("apps/web architecture boundaries (ADR-0001 / ADR-0007)", () => {
  it("declares web package without backend, database, or admin UI dependencies", () => {
    const pkg = JSON.parse(readFileSync(path.join(WEB_ROOT, "package.json"), "utf8")) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(pkg.name).toBe("web");

    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const forbidden of ["@workspace/db", "@workspace/ui", "pg", "ioredis"]) {
      expect(allDeps).not.toHaveProperty(forbidden);
    }
  });

  it("never imports backend/database/admin-ui modules or template placeholder GitHub links", () => {
    const forbiddenPatterns = [
      /(?:from|import\s*\()\s*["']@workspace\/db(?:\/[^"']*)?["']/,
      /(?:from|import\s*\()\s*["']@workspace\/ui(?:\/[^"']*)?["']/,
      /(?:from|import\s*\()\s*["']pg["']/,
      /(?:from|import\s*\()\s*["']ioredis["']/,
      /fuma-nama\/fumadocs/,
    ];

    const files = globSync("**/*.{ts,tsx}", { cwd: SRC_DIR, exclude: ["routeTree.gen.ts"] });
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const filePath = path.join(SRC_DIR, file);
      const content = readFileSync(filePath, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `${path.relative(WEB_ROOT, filePath)} matched ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});
