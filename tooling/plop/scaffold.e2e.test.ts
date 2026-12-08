import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const BIN_PATH = resolve(import.meta.dirname, "bin.mjs");

const WIRED_FILES = [
  "packages/db/src/schema/index.ts",
  "packages/shared/src/permissions.ts",
  "apps/api/src/app.ts",
  "apps/admin/src/lib/menu.ts",
  "apps/admin/src/lib/query-keys.ts",
  "apps/admin/src/routeTree.gen.ts",
  "apps/api/dist/openapi.json",
  "packages/api-client/src/generated/schema.d.ts",
] as const;

function runCmd(cmd: string, args: string[]) {
  try {
    execFileSync(cmd, args, {
      cwd: REPO_ROOT,
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string };
    const details = [err.message, err.stdout, err.stderr].filter(Boolean).join("\n---\n");
    throw new Error(details);
  }
}

function removeDirIfEmpty(absDir: string) {
  if (!existsSync(absDir)) return;
  const entries = readdirSync(absDir);
  if (entries.length === 0) {
    rmSync(absDir, { recursive: true, force: true });
  }
}

describe("Plop full-repo scaffold E2E (Data Scope + existing table + OpenAPI + oxlint + tsc)", () => {
  it("generates Data-Scope and existing-table modules and passes tsr, openapi:sync, oxlint, and tsc", () => {
    const snapshots = new Map<string, string | null>();
    for (const relPath of WIRED_FILES) {
      const absPath = resolve(REPO_ROOT, relPath);
      snapshots.set(relPath, existsSync(absPath) ? readFileSync(absPath, "utf8") : null);
    }

    const createdPaths = [
      "packages/db/src/schema/scaffold-orders.ts",
      "apps/api/src/modules/scaffold-orders",
      "apps/admin/src/routes/_dashboard/biz/scaffold-orders.tsx",
      "apps/admin/src/components/biz/scaffold-order-form-dialog.tsx",
      "apps/api/src/modules/scaffold-files",
      "apps/admin/src/routes/_dashboard/system/scaffold-files.tsx",
      "apps/admin/src/components/system/scaffold-file-form-dialog.tsx",
    ];

    try {
      // 1. New Data-Scope module in new group ("biz") + idempotent re-run
      const orderArgs = [
        BIN_PATH,
        "--name",
        "scaffoldOrders",
        "--label",
        "示例订单",
        "--group",
        "biz",
        "--groupLabel",
        "业务模块",
        "--enableDataScope",
        "true",
        "--schemaSource",
        "new",
        "--fields",
        "title:string:required:unique,status:enum(draft|approved):required,amount:number,isUrgent:boolean,remark:text,dueAt:datetime",
        "--runRouteGen",
        "false",
      ];
      runCmd("node", orderArgs);
      runCmd("node", orderArgs);

      const permAfterRepeat = readFileSync(
        resolve(REPO_ROOT, "packages/shared/src/permissions.ts"),
        "utf8",
      );
      expect(permAfterRepeat.match(/BIZ_SCAFFOLD_ORDER_LIST:/g)?.length).toBe(1);

      // 2. Existing-table derivation from packages/db/src/schema/files.ts (auto-detects Data Scope)
      runCmd("node", [
        BIN_PATH,
        "--name",
        "scaffoldFiles",
        "--label",
        "示例文件",
        "--group",
        "system",
        "--schemaSource",
        "existing",
        "--sourceSchemaFile",
        "packages/db/src/schema/files.ts",
        "--sourceTableExport",
        "sysFiles",
        "--runRouteGen",
        "false",
      ]);

      const derivedService = readFileSync(
        resolve(REPO_ROOT, "apps/api/src/modules/scaffold-files/service.ts"),
        "utf8",
      );
      expect(derivedService).toContain("schema.sysFiles");
      expect(derivedService).toContain("buildDataScopeFilter");

      // 3. Route tree generation + OpenAPI sync + type-aware lint + full workspace typecheck + RBAC/boundary tests
      runCmd("pnpm", ["--filter", "admin", "generate-routes"]);
      runCmd("pnpm", ["openapi:sync"]);
      runCmd("pnpm", ["lint"]);
      runCmd("pnpm", ["typecheck"]);
      runCmd("pnpm", ["--filter", "@workspace/shared", "test"]);
      runCmd("pnpm", ["--filter", "admin", "test"]);
    } finally {
      for (const relPath of createdPaths) {
        const absPath = resolve(REPO_ROOT, relPath);
        if (existsSync(absPath)) {
          rmSync(absPath, { recursive: true, force: true });
        }
      }

      removeDirIfEmpty(resolve(REPO_ROOT, "apps/admin/src/routes/_dashboard/biz"));
      removeDirIfEmpty(resolve(REPO_ROOT, "apps/admin/src/components/biz"));

      for (const [relPath, original] of snapshots) {
        const absPath = resolve(REPO_ROOT, relPath);
        if (original === null) {
          if (existsSync(absPath)) {
            rmSync(absPath, { force: true });
          }
        } else {
          writeFileSync(absPath, original, "utf8");
        }
      }
    }
  });
});
