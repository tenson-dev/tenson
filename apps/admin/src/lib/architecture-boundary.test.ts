import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

function listFiles(dir: string, extensionPattern: RegExp): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = resolve(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      results.push(...listFiles(fullPath, extensionPattern));
    } else if (extensionPattern.test(entry)) {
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
    expect(allDeps["drizzle-orm"]).toBeUndefined();
    expect(allDeps["better-auth"]).toBeUndefined();
    expect(allDeps.pg).toBeUndefined();
    expect(allDeps.ioredis).toBeUndefined();
  });

  it("never imports server-only auth, database, or redis modules in apps/admin/src", () => {
    const srcDir = resolve(import.meta.dirname, "..");
    const forbiddenImport =
      /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)["'](?:@workspace\/auth\/server|@workspace\/db|drizzle-orm|pg|ioredis|better-auth\/adapters|better-auth(?:\/(?!client|react))?|(?:\.\.\/)+(?:api|packages\/db))(?:\/|["'])/;

    for (const filePath of listFiles(srcDir, /\.(ts|tsx|js|jsx|mjs|cjs)$/)) {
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

  it("verifies compiled apps/admin/dist contains zero server auth, database, or redis leaks when built", () => {
    const distDir = resolve(import.meta.dirname, "../../dist");
    if (!existsSync(distDir)) {
      return;
    }

    const forbiddenBundleToken =
      /@workspace\/auth\/server|better-auth\/adapters|drizzle-orm|pg-pool|ioredis/;
    for (const filePath of listFiles(distDir, /\.(js|mjs|cjs)$/)) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `Server-only code leaked into bundle ${filePath}`).not.toMatch(
        forbiddenBundleToken,
      );
    }

    const clientDistDir = resolve(distDir, "client");
    if (existsSync(clientDistDir)) {
      for (const filePath of listFiles(clientDistDir, /\.(js|mjs|cjs)$/)) {
        const content = readFileSync(filePath, "utf8");
        expect(content, `SSR-only helper leaked into client bundle ${filePath}`).not.toContain(
          "getRequestHeader",
        );
      }
    }
  });

  it("enforces GLOSSARY.md canonical terminology across apps/admin/src", () => {
    const srcDir = resolve(import.meta.dirname, "..");
    const menuSearchFile = resolve(srcDir, "lib/menu.ts");

    for (const filePath of listFiles(srcDir, /\.(ts|tsx)$/)) {
      if (filePath.endsWith(".test.ts") || filePath.endsWith(".test.tsx")) {
        continue;
      }
      const source = readFileSync(filePath, "utf8");
      expect(source, `Use canonical "用户" instead of "账号" in ${filePath}`).not.toContain("账号");
      if (filePath !== menuSearchFile) {
        expect(
          source,
          `Use canonical "操作审计日志" instead of "操作日志" in ${filePath}`,
        ).not.toContain("操作日志");
      }
    }
  });

  it("enforces monorepo catalog:, devDependencies, and DB driver dependency hygiene", () => {
    const repoRoot = resolve(import.meta.dirname, "../../../..");
    const workspaceManifestPaths = [
      "package.json",
      ...["apps", "packages"].flatMap((group) =>
        readdirSync(resolve(repoRoot, group))
          .map((dir) => `${group}/${dir}/package.json`)
          .filter((relPath) => existsSync(resolve(repoRoot, relPath))),
      ),
    ];

    const devOnlyPackages = new Set([
      "tailwindcss",
      "shadcn",
      "testcontainers",
      "@testcontainers/postgresql",
      "@testcontainers/redis",
      "vitest",
      "drizzle-kit",
      "typescript",
    ]);
    const dbExclusivePackages = new Set(["pg", "drizzle-kit"]);
    const usageByPackage = new Map<string, Array<{ manifest: string; specifier: string }>>();

    for (const relPath of workspaceManifestPaths) {
      const pkg = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };

      for (const [dep, specifier] of Object.entries(pkg.dependencies ?? {})) {
        expect(specifier, `Forbidden "latest" in ${relPath} dependencies.${dep}`).not.toBe(
          "latest",
        );
        expect(
          devOnlyPackages.has(dep),
          `Build/test tool "${dep}" must be in devDependencies, not dependencies (${relPath})`,
        ).toBe(false);
        if (dbExclusivePackages.has(dep)) {
          expect(relPath, `DB driver "${dep}" must belong exclusively to packages/db`).toBe(
            "packages/db/package.json",
          );
        }
        if (!specifier.startsWith("workspace:")) {
          const list = usageByPackage.get(dep) ?? [];
          list.push({ manifest: relPath, specifier });
          usageByPackage.set(dep, list);
        }
      }

      for (const [dep, specifier] of Object.entries(pkg.devDependencies ?? {})) {
        expect(specifier, `Forbidden "latest" in ${relPath} devDependencies.${dep}`).not.toBe(
          "latest",
        );
        if (dbExclusivePackages.has(dep)) {
          expect(relPath, `DB tool "${dep}" must belong exclusively to packages/db`).toBe(
            "packages/db/package.json",
          );
        }
        if (!specifier.startsWith("workspace:")) {
          const list = usageByPackage.get(dep) ?? [];
          list.push({ manifest: relPath, specifier });
          usageByPackage.set(dep, list);
        }
      }
    }

    for (const [dep, entries] of usageByPackage) {
      const uniqueManifests = new Set(entries.map((entry) => entry.manifest));
      if (uniqueManifests.size >= 2) {
        for (const entry of entries) {
          expect(
            entry.specifier,
            `Shared dependency "${dep}" in ${entry.manifest} must use "catalog:"`,
          ).toBe("catalog:");
        }
      }
    }
  });
});
