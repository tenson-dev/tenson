import { existsSync, globSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

const forbiddenAuthReference = /\bbetter[- ]auth\b|@workspace\/auth\b/iu;
const repoRoot = resolve(import.meta.dirname, "../../../..");
const workspaceManifestPaths = globSync(["apps/*/package.json", "packages/*/package.json"], {
  cwd: repoRoot,
});

function listWorkspaceSources(): string[] {
  return workspaceManifestPaths.flatMap((manifest) => {
    const workspace = dirname(resolve(repoRoot, manifest));
    return globSync("**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,mdx}", {
      cwd: workspace,
      exclude: ["**/{node_modules,dist,coverage,.output,.source,.tanstack,.turbo}"],
    }).map((file) => resolve(workspace, file));
  });
}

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

describe("ADR-0011 authentication boundaries", () => {
  it("keeps retired authentication packages out of all application and package workspaces", () => {
    const manifests = workspaceManifestPaths.map((manifest) => resolve(repoRoot, manifest));
    for (const file of [...manifests, ...listWorkspaceSources()]) {
      expect(
        readFileSync(file, "utf8"),
        `Retired authentication dependency in ${relative(repoRoot, file)}`,
      ).not.toMatch(forbiddenAuthReference);
    }
  });

  it("keeps credential primitives and token hashes inside the API Sessions module", () => {
    const authenticationTables =
      /\b(?:sysSessions|sysPasswordResetTokens|sys_sessions|sys_password_reset_tokens)\b/u;
    const tokenHashColumns = /\b(?:tokenHash|token_hash)\b/u;
    const credentialPrimitiveImport =
      /["'][^"'\n]*\bsessions\/(?:cookie|password|token)(?:\.[cm]?[jt]s)?["']/u;
    const unprojectedCredentialRead =
      /\bselect\s+\*\s+from\s+(?:(?:"public"|public)\.)?"?(?:sys_sessions|sys_password_reset_tokens)\b|\.select\(\s*\)\s*\.from\(\s*(?:schema\.)?(?:sysSessions|sysPasswordResetTokens)\b/iu;

    for (const file of listWorkspaceSources()) {
      const location = relative(repoRoot, file).split(sep).join("/");
      // Test fixtures can inspect persisted hashes. The database package declares their columns.
      if (
        /\.(?:test|spec)\.[^.]+$/u.test(location) ||
        location.startsWith("apps/api/src/test-utils/") ||
        location.startsWith("apps/api/src/modules/sessions/") ||
        location === "packages/db/src/schema/auth.ts"
      ) {
        continue;
      }

      const source = readFileSync(file, "utf8");
      expect(source, `Credential primitive outside the Sessions module in ${location}`).not.toMatch(
        credentialPrimitiveImport,
      );
      if (authenticationTables.test(source)) {
        expect(source, `Credential hash outside the Sessions module in ${location}`).not.toMatch(
          tokenHashColumns,
        );
        expect(source, `Unprojected authentication table read in ${location}`).not.toMatch(
          unprojectedCredentialRead,
        );
      }
    }
  });
});

describe("ADR-0001 & ADR-0011 architecture boundary for apps/admin", () => {
  it("never depends on auth, database, or redis packages", () => {
    const pkgPath = resolve(import.meta.dirname, "../../package.json");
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

  it("keeps authentication in the API workspace", () => {
    expect(existsSync(resolve(import.meta.dirname, "../../../../packages/auth"))).toBe(false);
  });

  it("keeps auth engine references and backend imports out of admin source", () => {
    const srcDir = resolve(import.meta.dirname, "..");
    const forbiddenImport =
      /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)["'](?:@workspace\/db|drizzle-orm|pg|ioredis|(?:\.\.\/)+(?:api|packages\/(?:auth|db)))(?:\/|["'])/;

    const sourceFiles = [
      ...listFiles(srcDir, /\.(ts|tsx|js|jsx|mjs|cjs)$/),
      resolve(srcDir, "../server.mjs"),
    ];
    for (const filePath of sourceFiles) {
      if (filePath.endsWith(".test.ts") || filePath.endsWith(".test.tsx")) {
        continue;
      }
      const source = readFileSync(filePath, "utf8");
      expect(source, `Forbidden auth engine reference in ${filePath}`).not.toMatch(
        forbiddenAuthReference,
      );
      expect(source, `Forbidden server import detected in ${filePath}`).not.toMatch(
        forbiddenImport,
      );
    }
  });

  it("keeps auth, database, and redis packages out of admin build artifacts", () => {
    const distDir = resolve(import.meta.dirname, "../../dist");
    if (!existsSync(distDir)) {
      return;
    }

    const forbiddenBundleToken = /drizzle-orm|pg-pool|ioredis/;
    for (const filePath of listFiles(distDir, /\.(js|mjs|cjs|css|html|json|map)$/)) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `Forbidden auth engine reference in bundle ${filePath}`).not.toMatch(
        forbiddenAuthReference,
      );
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
