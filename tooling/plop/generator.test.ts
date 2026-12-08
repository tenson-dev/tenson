import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { parseFieldsDsl } from "./field-parser";
import { buildModuleNaming } from "./naming";
import { parseDrizzleSchemaFile } from "./schema-parser";
import {
  wireAdminMenuFile,
  wireAdminQueryKeysFile,
  wireApiAppFile,
  wirePermissionsFile,
  wireSchemaIndex,
  type WiringContext,
} from "./wiring";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const BIN_PATH = resolve(import.meta.dirname, "bin.mjs");

const tempDirs: string[] = [];

function createTempRepoFixture(): string {
  const root = mkdtempSync(resolve(tmpdir(), "tanstack-admin-plop-"));
  tempDirs.push(root);

  const filesToCopy = [
    "packages/db/src/schema/index.ts",
    "packages/db/src/schema/configs.ts",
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

describe("Plop naming & field-parser", () => {
  it("normalizes singular/plural and casing variants accurately", () => {
    expect(buildModuleNaming("projects")).toMatchObject({
      kebabSingular: "project",
      kebabPlural: "projects",
      camelSingular: "project",
      camelPlural: "projects",
      pascalSingular: "Project",
      pascalPlural: "Projects",
      snakePlural: "projects",
    });

    expect(buildModuleNaming("workOrders")).toMatchObject({
      kebabSingular: "work-order",
      kebabPlural: "work-orders",
      camelSingular: "workOrder",
      camelPlural: "workOrders",
      pascalSingular: "WorkOrder",
      pascalPlural: "WorkOrders",
      snakePlural: "work_orders",
    });

    expect(buildModuleNaming("statuses")).toMatchObject({
      kebabSingular: "status",
      kebabPlural: "statuses",
    });
  });

  it("parses --fields DSL with types, modifiers, enums, and defaults", () => {
    const parsed = parseFieldsDsl(
      "title:string:required:unique,status:enum(draft|published):required,amount:number,isActive:boolean,remark:text,publishedAt:datetime",
    );

    expect(parsed).toHaveLength(6);
    expect(parsed[0]).toMatchObject({
      name: "title",
      columnName: "title",
      kind: "string",
      pgType: "text",
      required: true,
      unique: true,
      searchable: true,
    });
    expect(parsed[1]).toMatchObject({
      name: "status",
      kind: "enum",
      enumValues: ["draft", "published"],
      required: true,
      filterable: true,
      defaultValue: "draft",
    });
    expect(parsed[2]).toMatchObject({
      name: "amount",
      kind: "number",
      pgType: "integer",
      required: false,
    });
    expect(parsed[3]).toMatchObject({
      name: "isActive",
      columnName: "is_active",
      kind: "boolean",
      pgType: "boolean",
      required: true,
      filterable: true,
    });
    expect(parsed[4]).toMatchObject({
      name: "remark",
      kind: "text",
      required: false,
    });
    expect(parsed[5]).toMatchObject({
      name: "publishedAt",
      columnName: "published_at",
      kind: "datetime",
      pgType: "timestamp",
      required: false,
    });
  });

  it("rejects reserved system fields and invalid field types", () => {
    expect(() => parseFieldsDsl("deptId:number")).toThrow(/managed automatically/);
    expect(() => parseFieldsDsl("foo:unknownType")).toThrow(/Unsupported field type/);
    expect(() => parseFieldsDsl("status:enum()")).toThrow(/Unsupported field type|at least one/);
  });
});

describe("Drizzle AST schema-parser (read-only)", () => {
  it("parses sysNotices and resolves imported enum values", () => {
    const tables = parseDrizzleSchemaFile(resolve(REPO_ROOT, "packages/db/src/schema/notices.ts"));
    const sysNotices = tables.find((t) => t.exportName === "sysNotices");
    expect(sysNotices).toBeDefined();
    expect(sysNotices?.tableName).toBe("sys_notices");
    expect(sysNotices?.enableDataScope).toBe(false);
    expect(sysNotices?.hasCreatedBy).toBe(true);
    expect(sysNotices?.hasUpdatedAt).toBe(true);

    const noticeTypeField = sysNotices?.businessFields.find((f) => f.name === "noticeType");
    expect(noticeTypeField?.kind).toBe("enum");
    expect(noticeTypeField?.enumValues).toEqual(["notice", "announcement"]);
  });

  it("parses sysConfigs and excludes actor updatedBy from form fields", () => {
    const tables = parseDrizzleSchemaFile(resolve(REPO_ROOT, "packages/db/src/schema/configs.ts"));
    expect(tables).toHaveLength(1);
    const sysConfigs = tables[0];
    expect(sysConfigs?.exportName).toBe("sysConfigs");
    expect(sysConfigs?.enableDataScope).toBe(false);
    expect(sysConfigs?.hasCreatedBy).toBe(false);
    expect(sysConfigs?.businessFields.map((f) => f.name)).toEqual([
      "configKey",
      "name",
      "configValue",
      "isBuiltin",
      "remark",
    ]);
    expect(sysConfigs?.businessFields.find((f) => f.name === "configKey")?.unique).toBe(true);
  });

  it("parses sysFiles and auto-detects Data Scope via deptId + createdBy", () => {
    const tables = parseDrizzleSchemaFile(resolve(REPO_ROOT, "packages/db/src/schema/files.ts"));
    expect(tables).toHaveLength(1);
    const sysFiles = tables[0];
    expect(sysFiles?.exportName).toBe("sysFiles");
    expect(sysFiles?.enableDataScope).toBe(true);
    expect(sysFiles?.hasDeptId).toBe(true);
    expect(sysFiles?.hasCreatedBy).toBe(true);
    expect(sysFiles?.hasUpdatedAt).toBe(false);
    expect(
      sysFiles?.businessFields.find((f) => f.name === "status")?.enumValues.length,
    ).toBeGreaterThan(0);
  });
});

describe("Idempotent wiring helpers", () => {
  const newGroupCtx: WiringContext = {
    kebabSingular: "project",
    kebabPlural: "projects",
    camelSingular: "project",
    camelPlural: "projects",
    pascalSingular: "Project",
    pascalPlural: "Projects",
    label: "项目管理",
    group: "biz",
    groupLabel: "业务管理",
    groupUpper: "BIZ",
    permissionPrefix: "biz:project",
    permissionConstBase: "BIZ_PROJECT",
    routePath: "/biz/projects",
    apiBasePath: "/api/projects",
    tableExport: "bizProjects",
    rowTypeName: "ProjectRow",
    newRowTypeName: "NewProjectRow",
  };

  it("wires new group DIR before child MENU & ACTIONs and stays idempotent", () => {
    const permSource = readFileSync(
      resolve(REPO_ROOT, "packages/shared/src/permissions.ts"),
      "utf8",
    );
    const once = wirePermissionsFile(permSource, newGroupCtx);
    const twice = wirePermissionsFile(once, newGroupCtx);

    expect(once).toBe(twice);
    expect(once).toContain('BIZ: "biz",');
    expect(once).toContain('BIZ_PROJECT_LIST: "biz:project:list",');
    expect(once).toContain('{ label: "项目管理", value: "biz:project:" }');

    const dirIndex = once.indexOf("code: PERMISSIONS.BIZ,");
    const menuIndex = once.indexOf("code: PERMISSIONS.BIZ_PROJECT_LIST,");
    const createIndex = once.indexOf("code: PERMISSIONS.BIZ_PROJECT_CREATE,");
    expect(dirIndex).toBeGreaterThan(-1);
    expect(dirIndex).toBeLessThan(menuIndex);
    expect(menuIndex).toBeLessThan(createIndex);
  });

  it("attaches new MENU under existing DIR block before the next DIR", () => {
    const permSource = readFileSync(
      resolve(REPO_ROOT, "packages/shared/src/permissions.ts"),
      "utf8",
    );
    const systemChildCtx: WiringContext = {
      ...newGroupCtx,
      group: "system",
      groupLabel: "系统管理",
      groupUpper: "SYSTEM",
      permissionPrefix: "system:project",
      permissionConstBase: "SYSTEM_PROJECT",
      routePath: "/system/projects",
    };

    const wired = wirePermissionsFile(permSource, systemChildCtx);
    const systemDirPos = wired.indexOf("code: PERMISSIONS.SYSTEM,");
    const menuPos = wired.indexOf("code: PERMISSIONS.SYSTEM_PROJECT_LIST,");
    const logDirPos = wired.indexOf("code: PERMISSIONS.LOG,");

    expect(menuPos).toBeGreaterThan(systemDirPos);
    expect(menuPos).toBeLessThan(logDirPos);
  });

  it("idempotently wires schema index, app.ts, menu.ts, and query-keys.ts", () => {
    const schemaIdx = readFileSync(resolve(REPO_ROOT, "packages/db/src/schema/index.ts"), "utf8");
    const appSrc = readFileSync(resolve(REPO_ROOT, "apps/api/src/app.ts"), "utf8");
    const menuSrc = readFileSync(resolve(REPO_ROOT, "apps/admin/src/lib/menu.ts"), "utf8");
    const qkSrc = readFileSync(resolve(REPO_ROOT, "apps/admin/src/lib/query-keys.ts"), "utf8");

    expect(wireSchemaIndex(wireSchemaIndex(schemaIdx, newGroupCtx), newGroupCtx)).toBe(
      wireSchemaIndex(schemaIdx, newGroupCtx),
    );
    expect(wireApiAppFile(wireApiAppFile(appSrc, newGroupCtx), newGroupCtx)).toBe(
      wireApiAppFile(appSrc, newGroupCtx),
    );
    expect(wireAdminMenuFile(wireAdminMenuFile(menuSrc, newGroupCtx), newGroupCtx)).toBe(
      wireAdminMenuFile(menuSrc, newGroupCtx),
    );
    expect(wireAdminQueryKeysFile(wireAdminQueryKeysFile(qkSrc, newGroupCtx), newGroupCtx)).toBe(
      wireAdminQueryKeysFile(qkSrc, newGroupCtx),
    );
  });
});

describe("Plop CLI isolated os.tmpdir() generation", () => {
  it("generates full Data-Scope module into tmpdir cleanly with zero forbidden UI elements", () => {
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
        "--groupLabel",
        "业务管理",
        "--enableDataScope",
        "true",
        "--schemaSource",
        "new",
        "--fields",
        "title:string:required:unique,status:enum(draft|published):required,amount:number,isActive:boolean,remark:text,publishedAt:datetime",
        "--runRouteGen",
        "false",
      ],
      { cwd: REPO_ROOT, stdio: "pipe" },
    );

    const expectedFiles = [
      "packages/db/src/schema/projects.ts",
      "apps/api/src/modules/projects/schema.ts",
      "apps/api/src/modules/projects/service.ts",
      "apps/api/src/modules/projects/route.ts",
      "apps/admin/src/routes/_dashboard/biz/projects.tsx",
      "apps/admin/src/components/biz/project-form-dialog.tsx",
    ];
    for (const relPath of expectedFiles) {
      expect(existsSync(resolve(tmpRoot, relPath)), `Missing ${relPath}`).toBe(true);
    }

    const serviceSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/projects/service.ts"),
      "utf8",
    );
    expect(serviceSrc).toContain("toContainsLikePattern");
    expect(serviceSrc).toContain("buildDataScopeFilter");
    expect(serviceSrc).toContain("withDataScope");
    expect(serviceSrc).toContain("isDeptInDataScope");
    expect(serviceSrc).toContain("recordAuditDiff");
    expect(serviceSrc).not.toMatch(/%\$\{/);

    const routeSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/projects/route.ts"),
      "utf8",
    );
    expect(routeSrc).toContain("runtime.protect(");
    expect(routeSrc).toContain("requireAuthzContext");
    expect(routeSrc).not.toContain('c.get("auth")!');

    const pageSrc = readFileSync(
      resolve(tmpRoot, "apps/admin/src/routes/_dashboard/biz/projects.tsx"),
      "utf8",
    );
    const dialogSrc = readFileSync(
      resolve(tmpRoot, "apps/admin/src/components/biz/project-form-dialog.tsx"),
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
    expect(dialogSrc).toContain("@tanstack/react-form");
    expect(dialogSrc).toContain("useApiAction");
    expect(dialogSrc).toContain("DateTimePicker");
    expect(dialogSrc).toContain("NumberInput");
    expect(dialogSrc).toContain("DeptTreeSelect");
  });
});
