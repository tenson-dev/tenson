import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { planModuleScaffold, scaffoldModule } from "./scaffolder";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const BIN_PATH = resolve(import.meta.dirname, "bin.mjs");

const tempDirs: string[] = [];

function createTempRepoFixture(): string {
  const root = mkdtempSync(resolve(tmpdir(), "tanstack-admin-plop-"));
  tempDirs.push(root);

  const filesToCopy = [
    "packages/db/src/schema/index.ts",
    "packages/db/src/schema/configs.ts",
    "packages/db/src/schema/files.ts",
    "packages/db/src/schema/notices.ts",
    "packages/shared/src/permissions.ts",
    "apps/api/src/app.ts",
    "apps/admin/src/lib/menu.ts",
    "apps/admin/src/lib/query-keys.ts",
  ];

  for (const relPath of filesToCopy) {
    cpSync(resolve(REPO_ROOT, relPath), resolve(root, relPath));
  }

  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Module Scaffolder programmatic interface", () => {
  it("generates a full Data-Scope module in-process, wires integration files idempotently, and emits zero forbidden UI elements", () => {
    const tmpRoot = createTempRepoFixture();
    const formatSpy = vi.fn();
    const routeGenSpy = vi.fn();

    const input = {
      name: "workOrders",
      label: "工单管理",
      group: "biz",
      groupLabel: "业务管理",
      enableDataScope: true,
      schemaSource: "new" as const,
      fields:
        "title:string:required:unique,status:enum(draft|published):required,amount:number,isActive:boolean,remark:text,publishedAt:datetime",
      runRouteGen: true,
    };

    const firstRun = scaffoldModule(input, {
      targetRoot: tmpRoot,
      postHooks: { formatFiles: formatSpy, generateRoutes: routeGenSpy },
    });

    expect(firstRun.context).toMatchObject({
      kebabSingular: "work-order",
      kebabPlural: "work-orders",
      camelSingular: "workOrder",
      camelPlural: "workOrders",
      pascalSingular: "WorkOrder",
      pascalPlural: "WorkOrders",
      tableName: "biz_work_orders",
      enableDataScope: true,
    });
    expect(firstRun.generatedFiles).toHaveLength(6);
    expect(firstRun.wiredFiles).toHaveLength(5);
    expect(formatSpy).toHaveBeenCalledTimes(1);
    expect(routeGenSpy).toHaveBeenCalledWith(tmpRoot);

    // Re-running scaffoldModule must leave all 5 wired integration files completely unchanged
    const permissionsAfterFirst = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions.ts"),
      "utf8",
    );
    const secondRun = scaffoldModule(input, {
      targetRoot: tmpRoot,
      postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() },
    });
    expect(secondRun.wiredFiles).toHaveLength(0);
    expect(readFileSync(resolve(tmpRoot, "packages/shared/src/permissions.ts"), "utf8")).toBe(
      permissionsAfterFirst,
    );

    // Verify DIR precedes MENU precedes ACTION in PERMISSION_CATALOG
    const dirIdx = permissionsAfterFirst.indexOf("code: PERMISSIONS.BIZ,");
    const menuIdx = permissionsAfterFirst.indexOf("code: PERMISSIONS.BIZ_WORK_ORDER_LIST,");
    const createIdx = permissionsAfterFirst.indexOf("code: PERMISSIONS.BIZ_WORK_ORDER_CREATE,");
    expect(dirIdx).toBeGreaterThan(-1);
    expect(dirIdx).toBeLessThan(menuIdx);
    expect(menuIdx).toBeLessThan(createIdx);
    expect(permissionsAfterFirst).toContain('{ label: "工单管理", value: "biz:work-order:" }');

    // Verify generated DB schema enforces non-null createdBy when Data Scope is enabled (ADR-0004)
    const dbSchemaSrc = readFileSync(
      resolve(tmpRoot, "packages/db/src/schema/work-orders.ts"),
      "utf8",
    );
    expect(dbSchemaSrc).toContain('createdBy: text("created_by")');
    expect(dbSchemaSrc).toContain(".notNull()");

    // Verify API service & route safety invariants
    const serviceSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/work-orders/service.ts"),
      "utf8",
    );
    expect(serviceSrc).toContain("toContainsLikePattern");
    expect(serviceSrc).toContain("buildDataScopeFilter");
    expect(serviceSrc).toContain("withDataScope");
    expect(serviceSrc).toContain("isDeptInDataScope");
    expect(serviceSrc).toContain("recordAuditDiff");
    expect(serviceSrc).not.toMatch(/%\$\{/);

    const routeSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/work-orders/route.ts"),
      "utf8",
    );
    expect(routeSrc).toContain("runtime.protect(");
    expect(routeSrc).toContain("requireAuthzContext");
    expect(routeSrc).not.toContain('c.get("auth")!');

    // Verify Admin UI avoids forbidden raw HTML tags & forbidden terminology
    const pageSrc = readFileSync(
      resolve(tmpRoot, "apps/admin/src/routes/_dashboard/biz/work-orders.tsx"),
      "utf8",
    );
    const dialogSrc = readFileSync(
      resolve(tmpRoot, "apps/admin/src/components/biz/work-order-form-dialog.tsx"),
      "utf8",
    );
    for (const uiSrc of [pageSrc, dialogSrc]) {
      expect(uiSrc).not.toMatch(
        /<(?:input|select|option|optgroup|textarea|table|thead|tbody|tfoot|tr|th|td|dialog|progress|hr)\b/,
      );
      expect(uiSrc).not.toContain("账号");
      expect(uiSrc).not.toContain("操作日志");
    }
    expect(pageSrc).toContain("<AdminPage");
    expect(pageSrc).toContain("<ServerDataTable");
    expect(pageSrc).toContain("<ConfirmActionDialog");
    expect(pageSrc).toContain("requirePermission");
    expect(dialogSrc).toContain("<FormDialog");
    expect(dialogSrc).toContain("DateTimePicker");
    expect(dialogSrc).toContain("NumberInput");
    expect(dialogSrc).toContain("DeptTreeSelect");
  });

  it("derives from existing Drizzle schemas, auto-detects Data Scope, resolves enums, and inserts under existing DIR groups", () => {
    const tmpRoot = createTempRepoFixture();

    // 1. Existing table with deptId + createdBy -> auto-enables Data Scope
    const filesPlan = planModuleScaffold(
      {
        schemaSource: "existing",
        sourceSchemaFile: "packages/db/src/schema/files.ts",
        name: "fileRecords",
        label: "文件记录",
        group: "system",
      },
      { targetRoot: REPO_ROOT },
    );
    expect(filesPlan.context.enableDataScope).toBe(true);
    expect(filesPlan.context.tableExport).toBe("sysFiles");
    expect(filesPlan.files).toHaveLength(5); // Does not regenerate DB schema

    // 2. Existing table with imported enums (`sysNotices`) and actor FK exclusion (`sysConfigs`)
    const noticesPlan = planModuleScaffold(
      {
        schemaSource: "existing",
        sourceSchemaFile: "packages/db/src/schema/notices.ts",
        sourceTableExport: "sysNotices",
        name: "noticeItems",
        label: "公告项",
        group: "system",
      },
      { targetRoot: REPO_ROOT },
    );
    const noticeTypeField = noticesPlan.context.fields.find((f) => f.name === "noticeType");
    expect(noticeTypeField?.kind).toBe("enum");
    expect(noticeTypeField?.enumValues).toEqual(["notice", "announcement"]);

    const configsResult = scaffoldModule(
      {
        schemaSource: "existing",
        sourceSchemaFile: "packages/db/src/schema/configs.ts",
        name: "configAudits",
        label: "参数配置镜像",
        group: "system",
        runRouteGen: false,
      },
      {
        targetRoot: tmpRoot,
        postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() },
      },
    );
    expect(configsResult.context.enableDataScope).toBe(false);
    expect(configsResult.context.fields.map((f) => f.name)).toEqual([
      "configKey",
      "name",
      "configValue",
      "isBuiltin",
      "remark",
    ]);

    // Existing DIR group (`SYSTEM`) inserts new MENU before the next DIR (`LOG`)
    const permSrc = readFileSync(resolve(tmpRoot, "packages/shared/src/permissions.ts"), "utf8");
    const systemDirPos = permSrc.indexOf("code: PERMISSIONS.SYSTEM,");
    const menuPos = permSrc.indexOf("code: PERMISSIONS.SYSTEM_CONFIG_AUDIT_LIST,");
    const logDirPos = permSrc.indexOf("code: PERMISSIONS.LOG,");
    expect(menuPos).toBeGreaterThan(systemDirPos);
    expect(menuPos).toBeLessThan(logDirPos);
  });

  it("rejects reserved system fields, invalid DSL types, and Data Scope on tables missing deptId/createdBy", () => {
    expect(() =>
      planModuleScaffold({ name: "items", fields: "deptId:number" }, { targetRoot: REPO_ROOT }),
    ).toThrow(/managed automatically/);

    expect(() =>
      planModuleScaffold({ name: "items", fields: "foo:unknownType" }, { targetRoot: REPO_ROOT }),
    ).toThrow(/Unsupported field type/);

    expect(() =>
      planModuleScaffold(
        {
          schemaSource: "existing",
          sourceSchemaFile: "packages/db/src/schema/configs.ts",
          name: "configs",
          enableDataScope: true,
        },
        { targetRoot: REPO_ROOT },
      ),
    ).toThrow(/deptId.*createdBy/);
  });

  it("wires CLI flags through bin.mjs into scaffoldModule cleanly", () => {
    const tmpRoot = createTempRepoFixture();

    execFileSync(
      "node",
      [
        BIN_PATH,
        "--dest",
        tmpRoot,
        "--name",
        "projects",
        "--label",
        "项目管理",
        "--group",
        "biz",
        "--enableDataScope",
        "true",
        "--schemaSource",
        "new",
        "--fields",
        "title:string:required:unique,status:enum(draft|published):required",
        "--runRouteGen",
        "false",
      ],
      { cwd: REPO_ROOT, stdio: "pipe" },
    );

    expect(existsSync(resolve(tmpRoot, "packages/db/src/schema/projects.ts"))).toBe(true);
    expect(existsSync(resolve(tmpRoot, "apps/api/src/modules/projects/route.ts"))).toBe(true);
    expect(existsSync(resolve(tmpRoot, "apps/admin/src/routes/_dashboard/biz/projects.tsx"))).toBe(
      true,
    );
  });
});
