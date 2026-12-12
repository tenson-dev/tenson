import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, repoRoot, workspaceManifestPaths } from "./workspaces";

describe("ADR-0001 & ADR-0011 architecture boundary for apps/admin", () => {
  it("never depends on auth, database, or redis packages", () => {
    const pkgPath = resolve(repoRoot, "apps/admin/package.json");
    const manifest = readFileSync(pkgPath, "utf8");
    expect(manifest).not.toMatch(forbiddenAuthReference);
    const pkg = JSON.parse(manifest) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = {
      ...pkg.dependencies,
      ...pkg.devDependencies,
    };

    expect(allDeps["@workspace/db"]).toBeUndefined();
    expect(allDeps["drizzle-orm"]).toBeUndefined();
    expect(allDeps.pg).toBeUndefined();
    expect(allDeps.ioredis).toBeUndefined();
  });
});

describe("Workspace dependency conventions", () => {
  it("enforces monorepo catalog:, devDependencies, and DB driver dependency hygiene", () => {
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

    for (const relPath of ["package.json", ...workspaceManifestPaths]) {
      const pkg = JSON.parse(readFileSync(resolve(repoRoot, relPath), "utf8")) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };

      for (const section of ["dependencies", "devDependencies"] as const) {
        for (const [dep, specifier] of Object.entries(pkg[section] ?? {})) {
          const location = `${relPath} ${section}.${dep}`;
          expect(specifier, `Forbidden "latest" in ${location}`).not.toBe("latest");
          if (section === "dependencies") {
            if (relPath === "packages/ui/package.json") {
              expect(dep, `Internal UI dependency in ${location}`).not.toMatch(/^@workspace\//u);
              expect(specifier, `Workspace link in ${location}`).not.toMatch(/^workspace:/u);
            }
            expect(
              devOnlyPackages.has(dep),
              `Build/test tool must be in devDependencies (${location})`,
            ).toBe(false);
          }
          if (dbExclusivePackages.has(dep)) {
            expect(
              relPath,
              `DB dependency must belong exclusively to packages/db (${location})`,
            ).toBe("packages/db/package.json");
          }
          if (!specifier.startsWith("workspace:")) {
            const list = usageByPackage.get(dep) ?? [];
            list.push({ manifest: relPath, specifier });
            usageByPackage.set(dep, list);
          }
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
