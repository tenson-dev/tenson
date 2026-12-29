import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdtempDisposableSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

import { SUPPORTED_LOCALES } from "@tenson/shared/i18n";
import { aroundAll, describe, expect, it } from "vitest";
import type { JsonTestResults } from "vitest/node";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BIN_PATH = resolve(import.meta.dirname, "../bin.mjs");

const ADMIN_AGENT_TESTS = [
  "apps/admin/tests/components/biz/scaffold-orders.agent.test.tsx",
  "apps/admin/tests/components/system/scaffold-files.agent.test.tsx",
] as const;

const WIRED_FILES = [
  "packages/db/src/schema/index.ts",
  "packages/shared/src/permissions/index.ts",
  "packages/shared/src/exports/index.ts",
  "packages/shared/src/schemas/index.ts",
  "apps/api/src/lib/runtime/excel-modules.ts",
  "apps/api/src/lib/runtime/attachments.ts",
  "apps/api/src/modules/translations/registry.ts",
  "apps/api/src/modules/agent/tools/custom-tools.ts",
  "packages/shared/src/i18n/messages/zh-CN.ts",
  "packages/shared/src/i18n/messages/en-US.ts",
  "packages/shared/src/i18n/messages/ja-JP.ts",
  ...SUPPORTED_LOCALES.flatMap((locale) => [
    `apps/admin/src/i18n/messages/${locale}/index.ts`,
    `apps/admin/src/i18n/messages/${locale}/shell.ts`,
    `apps/admin/src/i18n/messages/${locale}/exports.ts`,
  ]),
  "apps/api/src/app-routes.ts",
  "apps/admin/src/lib/layout/menu.ts",
  "apps/admin/src/lib/api/query-keys.ts",
  "apps/admin/src/routeTree.gen.ts",
  // tsr generate 也会补全空白路由或改写已有路由的路径。
  ...globSync("apps/admin/src/routes/**/*.{tsx,ts,jsx,js,vue}", { cwd: REPO_ROOT }),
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

describe("Plop full-repo scaffold E2E", () => {
  // Both modules rewrite shared files. Reuse one checkout for independently timed
  // checks and restore it even if generation fails before the first test.
  aroundAll(async (runSuite) => {
    const snapshots = new Map<string, string | null>();
    for (const relPath of WIRED_FILES) {
      const absPath = resolve(REPO_ROOT, relPath);
      snapshots.set(relPath, existsSync(absPath) ? readFileSync(absPath, "utf8") : null);
    }

    const createdPaths = [
      ...ADMIN_AGENT_TESTS,
      "packages/db/src/schema/scaffold-orders.ts",
      "packages/shared/src/permissions/scaffold-orders.ts",
      "packages/shared/src/exports/scaffold-orders.ts",
      "packages/shared/src/schemas/scaffold-orders.ts",
      "apps/api/tests/unit/modules/scaffold-orders.agent-tools.test.ts",
      "apps/admin/src/components/biz/scaffold-order-import-dialog.tsx",
      "packages/shared/src/permissions/scaffold-files.ts",
      "apps/api/src/modules/scaffold-orders",
      "apps/api/tests/unit/modules/scaffold-orders.schema.test.ts",
      "apps/admin/src/routes/_dashboard/biz/scaffold-orders.tsx",
      "apps/admin/src/components/biz/scaffold-order-form-dialog.tsx",
      "apps/api/src/modules/scaffold-files",
      "apps/api/tests/unit/modules/scaffold-files.schema.test.ts",
      "apps/admin/src/routes/_dashboard/system/scaffold-files.tsx",
      "apps/admin/src/components/system/scaffold-file-form-dialog.tsx",
      ...SUPPORTED_LOCALES.flatMap((locale) => [
        `apps/admin/src/i18n/messages/${locale}/scaffold-orders.ts`,
        `apps/admin/src/i18n/messages/${locale}/scaffold-files.ts`,
      ]),
    ];
    for (const path of createdPaths) {
      if (existsSync(resolve(REPO_ROOT, path))) {
        throw new Error(`Scaffold fixture path already exists: ${path}`);
      }
    }
    // 保留运行前就存在的空目录，生成失败时也只清理本次新增的目录。
    const newDirectories = [
      "apps/admin/src/routes/_dashboard/biz",
      "apps/admin/src/components/biz",
      "apps/admin/tests/components/biz",
      "apps/admin/.tanstack/tmp",
      "apps/admin/.tanstack",
      "apps/api/dist",
      "packages/api-client/src/generated",
    ]
      .map((path) => resolve(REPO_ROOT, path))
      .filter((path) => !existsSync(path));

    // OpenAPI 同步会重建 DB 和 Shared。保留原构建，避免生产入口继续加载示例模块。
    const backupRoot = mkdtempSync(resolve(REPO_ROOT, "node_modules/.plop-e2e-"));
    const builds = new Map<string, string | null>();
    try {
      for (const pkg of ["db", "shared", "agent"]) {
        const dist = resolve(REPO_ROOT, `packages/${pkg}/dist`);
        const backup = existsSync(dist) ? resolve(backupRoot, pkg) : null;
        if (backup) renameSync(dist, backup);
        builds.set(dist, backup);
      }

      const orderArgs = [
        BIN_PATH,
        "--name",
        "scaffoldOrders",
        "--label",
        "示例订单",
        "--labelEn",
        "Example order",
        "--labelJa",
        "サンプル注文",
        "--group",
        "biz",
        "--groupLabel",
        "业务模块",
        "--groupLabelEn",
        "Business modules",
        "--groupLabelJa",
        "業務モジュール",
        "--enableDataScope",
        "true",
        "--schemaSource",
        "new",
        "--fields",
        "title:string:required:unique:translatable,ownerDeptId:dept:required:filterable,priority:dict(sys_common_status):required,orderSeq:number:required:unique:label=订单序号,unitPrice:numeric:required,status:enum(draft|approved):required:sortable,amount:number,isUrgent:boolean,isArchived:boolean:optional,remark:text:translatable:searchable,dueAt:datetime,completedAt:datetime",
        "--attachments",
        "body,supplements",
        "--with-export",
        "true",
        "--with-import",
        "true",
        "--with-agent-tools",
        "true",
        "--runRouteGen",
        "false",
      ];
      // A repeated invocation must not duplicate permissions or translations.
      runCmd("node", orderArgs);
      runCmd("node", orderArgs);

      runCmd("node", [
        BIN_PATH,
        "--name",
        "scaffoldFiles",
        "--label",
        "示例文件",
        "--labelEn",
        "Example file",
        "--labelJa",
        "サンプルファイル",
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

      runCmd("pnpm", ["--filter", "@tenson/admin", "generate-routes"]);
      runCmd("pnpm", ["openapi:sync"]);
      await runSuite();
    } finally {
      for (const [dist, backup] of builds) {
        rmSync(dist, { recursive: true, force: true });
        if (backup) renameSync(backup, dist);
      }
      rmdirSync(backupRoot);

      for (const relPath of createdPaths) {
        const absPath = resolve(REPO_ROOT, relPath);
        if (existsSync(absPath)) {
          rmSync(absPath, { recursive: true, force: true });
        }
      }

      for (const [relPath, original] of snapshots) {
        const absPath = resolve(REPO_ROOT, relPath);
        if (original === null) {
          if (existsSync(absPath)) {
            rmSync(absPath, { force: true });
          }
        } else if (!existsSync(absPath) || readFileSync(absPath, "utf8") !== original) {
          writeFileSync(absPath, original, "utf8");
        }
      }
      for (const path of newDirectories) {
        if (existsSync(path) && readdirSync(path).length === 0) rmdirSync(path);
      }
    }
  });

  it("registers permissions and translations only once when regenerating a module", () => {
    const permIndexAfterRepeat = readFileSync(
      resolve(REPO_ROOT, "packages/shared/src/permissions/index.ts"),
      "utf8",
    );
    const permModuleAfterRepeat = readFileSync(
      resolve(REPO_ROOT, "packages/shared/src/permissions/scaffold-orders.ts"),
      "utf8",
    );
    expect(permIndexAfterRepeat.match(/scaffoldOrdersPermissionModule/g)?.length).toBe(3);
    expect(permModuleAfterRepeat.match(/BIZ_SCAFFOLD_ORDER_LIST:/g)?.length).toBe(1);
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = readFileSync(
        resolve(REPO_ROOT, `packages/shared/src/i18n/messages/${locale}.ts`),
        "utf8",
      );
      for (const action of ["LIST", "CREATE", "UPDATE", "DELETE", "EXPORT", "IMPORT"]) {
        expect(catalog.split(`[PERMISSIONS.BIZ_SCAFFOLD_ORDER_${action}]`)).toHaveLength(2);
      }
      expect(catalog.split('"biz:scaffold-order:"')).toHaveLength(2);
    }
    for (const locale of SUPPORTED_LOCALES) {
      const catalog = readFileSync(
        resolve(REPO_ROOT, `apps/admin/src/i18n/messages/${locale}/index.ts`),
        "utf8",
      );
      expect(catalog.split('from "./scaffold-orders"')).toHaveLength(2);
    }
  });

  it("derives Data Scope from the existing sysFiles table", () => {
    const derivedService = readFileSync(
      resolve(REPO_ROOT, "apps/api/src/modules/scaffold-files/service.ts"),
      "utf8",
    );
    expect(derivedService).toContain("schema.sysFiles");
    expect(derivedService).toContain("buildDataScopeFilter");
  });

  it("documents creation defaults without resetting omitted fields on PATCH", () => {
    const document: unknown = JSON.parse(
      readFileSync(resolve(REPO_ROOT, "apps/api/dist/openapi.json"), "utf8"),
    );
    const schemas = "components.schemas";
    expect(document).toHaveProperty(`${schemas}.CreateScaffoldOrderRequest.required`, [
      "title",
      "ownerDeptId",
      "priority",
      "orderSeq",
      "unitPrice",
    ]);
    expect(document).not.toHaveProperty(`${schemas}.UpdateScaffoldOrderRequest.required`);
    for (const [field, value] of Object.entries({ status: "draft", isUrgent: false })) {
      expect(document).toHaveProperty(
        `${schemas}.CreateScaffoldOrderRequest.properties.${field}.default`,
        value,
      );
      const update = `${schemas}.UpdateScaffoldOrderRequest.properties.${field}`;
      expect(document).toHaveProperty(update);
      expect(document).not.toHaveProperty(`${update}.default`);
    }
  });

  it("keeps all Locale catalogs consistent", () => {
    runCmd("pnpm", ["i18n:check"]);
  });

  it("passes type-aware lint with both generated modules", () => {
    runCmd("pnpm", ["lint"]);
  });

  it("typechecks the full workspace with the generated routes and OpenAPI client", () => {
    runCmd("pnpm", ["typecheck"]);
  });

  it("passes generated API unit tests", () => {
    runCmd("pnpm", [
      "--filter",
      "@tenson/api",
      "test:unit",
      "scaffold-orders.schema.test.ts",
      "scaffold-orders.agent-tools.test.ts",
    ]);
  });

  it("passes the shared package tests with the generated permissions", () => {
    runCmd("pnpm", ["--filter", "@tenson/shared", "test"]);
  });

  it("runs both generated agent contracts in the Admin suite", () => {
    using report = mkdtempDisposableSync(resolve(REPO_ROOT, "node_modules/.plop-admin-"));
    const file = resolve(report.path, "results.json");
    runCmd("pnpm", [
      "--filter",
      "@tenson/admin",
      "test",
      "--maxWorkers=4",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${file}`,
    ]);
    // 整套测试成功仍可能漏掉新文件，或只执行其中一部分。
    const { testResults } = JSON.parse(readFileSync(file, "utf8")) as JsonTestResults;
    for (const path of ADMIN_AGENT_TESTS) {
      const suite = testResults.find((result) => result.name === resolve(REPO_ROOT, path));
      const statuses = suite?.assertionResults.map(({ status }) => status);
      expect(statuses?.length, path).toBeGreaterThanOrEqual(5);
      expect(new Set(statuses), path).toEqual(new Set(["passed"]));
    }
  });

  it("respects workspace architecture boundaries with both generated modules", () => {
    runCmd("pnpm", ["architecture:check"]);
  });
});
