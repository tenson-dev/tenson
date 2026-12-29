import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { SUPPORTED_LOCALES } from "@tenson/shared/i18n";
import { Project, SyntaxKind } from "ts-morph";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseFieldsDsl } from "../field-parser";
import { parseCliArgs } from "../plopfile";
import { planModuleScaffold, scaffoldModule } from "../scaffolder";
import { parseDrizzleSchemaSource } from "../schema-parser";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const BIN_PATH = resolve(import.meta.dirname, "../bin.mjs");

const tempDirs: string[] = [];

function createTempRepoFixture(includeFeatureRegistries = false): string {
  const root = mkdtempSync(resolve(tmpdir(), "tenson-plop-"));
  tempDirs.push(root);

  const filesToCopy = [
    "packages/db/src/schema/index.ts",
    "packages/db/src/schema/configs.ts",
    "packages/db/src/schema/files.ts",
    "packages/db/src/schema/notices.ts",
    "packages/shared/src/permissions/index.ts",
    ...(includeFeatureRegistries
      ? [
          "packages/shared/src/exports/index.ts",
          "packages/shared/src/schemas/index.ts",
          "apps/api/src/lib/runtime/excel-modules.ts",
          "apps/api/src/lib/runtime/attachments.ts",
          "apps/api/src/modules/translations/registry.ts",
          "apps/api/src/modules/agent/tools/custom-tools.ts",
        ]
      : []),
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
  it("parses business Department, Dictionary and Entity Translation fields", () => {
    expect(
      parseFieldsDsl(
        "ownerDeptId:dept:required:filterable,priority:dict(sys_common_status),name:string:translatable,remark:text:translatable",
      ),
    ).toMatchObject([
      { kind: "dept", pgType: "bigint", departmentName: "ownerDeptName", filterable: true },
      { kind: "dict", dictCode: "sys_common_status", pgType: "text" },
      { kind: "string", translatable: true },
      { kind: "text", translatable: true },
    ]);
    expect(() => parseFieldsDsl("number:number:translatable")).toThrow("string or text");
    expect(() => parseFieldsDsl("deptId:dept")).toThrow("managed automatically");
    expect(
      parseDrizzleSchemaSource(`export const records = pgTable("records", {
      id: bigint("id", { mode: "number" }).primaryKey(),
      deptId: bigint("dept_id", { mode: "number" }).references(() => sysDepartments.id),
      ownerDeptId: bigint("owner_dept_id", { mode: "number" }).references(() => sysDepartments.id),
    });`)[0]?.businessFields,
    ).toMatchObject([{ name: "ownerDeptId", kind: "dept" }]);
  });

  it("accepts both CLI flag spellings and boolean or named Attachment Fields", () => {
    expect(
      parseCliArgs([
        "--attachments",
        "body,supplements",
        "--with-export",
        "--withImport=false",
        "--withAgentTools",
      ]),
    ).toMatchObject({
      attachments: "body,supplements",
      withExport: "true",
      withImport: "false",
      withAgentTools: "true",
    });
    expect(
      parseCliArgs([
        "--attachments",
        "--withExport",
        "true",
        "--with-import",
        "true",
        "--with-agent-tools=false",
      ]),
    ).toMatchObject({
      attachments: "true",
      withExport: "true",
      withImport: "true",
      withAgentTools: "false",
    });
  });

  it("generates and wires all opt-in modules idempotently", () => {
    const targetRoot = createTempRepoFixture(true);
    const input = {
      name: "testThings",
      label: "测试",
      labelEn: "Test",
      labelJa: "テスト",
      fields:
        "name:string:translatable,remark:text:translatable,ownerDeptId:dept:filterable,priority:dict(sys_common_status)",
      attachments: "body,supplements",
      withExport: true,
      withImport: true,
      withAgentTools: true,
      runRouteGen: false,
    };
    const first = scaffoldModule(input, { targetRoot });
    expect(first.context.attachmentFields).toEqual(["body", "supplements"]);
    expect(first.context.translatableFields.map(({ name }) => name)).toEqual(["name", "remark"]);
    expect(first.generatedFiles).toEqual(
      expect.arrayContaining([
        resolve(targetRoot, "apps/api/src/modules/test-things/attachments.ts"),
        resolve(targetRoot, "apps/api/src/modules/test-things/export.ts"),
        resolve(targetRoot, "apps/api/src/modules/test-things/import.ts"),
        resolve(targetRoot, "apps/api/src/modules/test-things/agent-tools.ts"),
      ]),
    );
    const read = (path: string) => readFileSync(resolve(targetRoot, path), "utf8");
    expect(read("packages/db/src/schema/test-things.ts")).toContain(
      'references(() => sysDepartments.id, { onDelete: "set null" })',
    );
    expect(read("apps/api/src/modules/test-things/service.ts")).toContain(
      "matchesEntityTranslation",
    );
    expect(read("apps/api/src/modules/test-things/service.ts")).toContain(
      "effectiveEntityTranslation",
    );
    expect(read("apps/api/src/modules/test-things/service.ts")).toContain("syncAttachments");
    expect(read("apps/api/src/modules/test-things/import.ts")).toContain("plan.authorize(tx)");
    expect(read("apps/api/src/modules/test-things/export.ts")).toContain("service.list");
    expect(read("apps/admin/src/components/biz/test-thing-form-dialog.tsx")).toContain(
      "<field.Department",
    );
    expect(read("apps/admin/src/components/biz/test-thing-form-dialog.tsx")).toContain(
      "<DictSelect",
    );
    expect(read("apps/admin/src/components/biz/test-thing-form-dialog.tsx")).toContain(
      "changedTranslations",
    );
    expect(read("apps/admin/src/routes/_dashboard/biz/test-things.tsx")).toContain(
      "<TableExportButton",
    );
    expect(read("apps/admin/src/routes/_dashboard/biz/test-things.tsx")).toContain(
      "<DataTableDictionaryFilter",
    );
    expect(read("apps/api/src/modules/translations/registry.ts")).toMatch(
      /test_thing: \["name",\s*"remark"\]/,
    );
    expect(read("apps/api/src/modules/agent/tools/custom-tools.ts")).toContain(
      "testThingsAgentTools",
    );
    expect(read("apps/api/src/lib/runtime/attachments.ts")).toContain("testThingAttachments");
    // Registration names can be correct even when moving the registry broke its relative imports.
    expect(read("apps/api/src/lib/runtime/attachments.ts")).toContain(
      "../../modules/test-things/attachments",
    );
    expect(read("apps/api/src/lib/runtime/excel-modules.ts")).toContain(
      "../../modules/test-things/export",
    );
    expect(read("apps/api/src/lib/runtime/excel-modules.ts")).toContain(
      "../../modules/test-things/import",
    );
    expect(read("apps/api/src/modules/agent/tools/custom-tools.ts")).toContain(
      "../../test-things/agent-tools",
    );
    expect(read("apps/admin/src/routes/_dashboard/biz/test-things.tsx")).toContain(
      "../../../components/table/server-data-table",
    );
    expect(read("apps/admin/src/components/biz/test-thing-form-dialog.tsx")).toContain(
      "../../lib/api/query-keys",
    );
    const snapshots = first.wiredFiles.map((path) => [path, readFileSync(path, "utf8")] as const);
    const second = scaffoldModule(input, { targetRoot });
    expect(second.wiredFiles).toEqual([]);
    for (const [path, contents] of snapshots) expect(readFileSync(path, "utf8")).toBe(contents);
  });

  it("preserves enum values containing colons and applies field modifiers in order", () => {
    const { context } = planModuleScaffold(
      {
        name: "alertRules",
        label: "告警规则",
        labelEn: "Alert rule",
        labelJa: "アラートルール",
        group: "monitor",
        fields:
          "state:enum(sync:all, queued|sync:all):required, note:text:search:sort, enabled:bool:required:optional",
      },
      { targetRoot: REPO_ROOT },
    );

    expect(context.tableName).toBe("sys_alert_rules");
    expect(context.fields).toMatchObject([
      { name: "state", enumValues: ["sync:all", "queued"], defaultValue: "sync:all" },
      { name: "note", searchable: true, sortable: true },
      { name: "enabled", required: false, defaultValue: undefined },
    ]);
    expect(context.filterableFieldNames).toEqual(["state", "enabled"]);
  });

  it.each([
    ["warehouses", "warehouse", "warehouses"],
    ["salesAnalysis", "sales-analysis", "sales-analyses"],
    ["departmentChild", "department-child", "department-children"],
    ["productSeries", "product-series", "product-series"],
  ])("derives the resource and collection names for %s", (name, singular, plural) => {
    const { context } = planModuleScaffold(
      {
        name,
        group: "biz",
        label: "测试",
        labelEn: "Test",
        labelJa: "テスト",
        fields: "title:string",
      },
      { targetRoot: REPO_ROOT },
    );
    expect(context.kebabSingular).toBe(singular);
    expect(context.kebabPlural).toBe(plural);
    expect(context.permissionPrefix).toBe("biz:" + singular);
  });

  it.each([
    ["draft|published", 2],
    ["draft", 1],
  ] as const)(
    "reserves unique values for creation in generated agent tests with enum(%s)",
    (options, count) => {
      const root = createTempRepoFixture();
      scaffoldModule(
        {
          name: "tickets",
          label: "工单",
          labelEn: "Ticket",
          labelJa: "チケット",
          group: "biz",
          schemaSource: "new",
          fields: `title:string:required:unique,serialNo:number:required:unique,status:enum(${options}):required:unique`,
          wireIntegrationPoints: false,
          runRouteGen: false,
        },
        { targetRoot: root, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
      );
      const source = new Project().addSourceFileAtPath(
        resolve(root, "apps/admin/tests/components/biz/tickets.agent.test.tsx"),
      );
      const existing = source
        .getVariableDeclarationOrThrow("existing")
        .getInitializerIfKindOrThrow(SyntaxKind.ArrayLiteralExpression);
      expect(existing.getElements()).toHaveLength(count - 1);
      const fields = ["values", "existing"].flatMap((name) =>
        source
          .getVariableDeclarationOrThrow(name)
          .getDescendantsOfKind(SyntaxKind.PropertyAssignment),
      );
      for (const name of ["title", "serialNo", "status"]) {
        const values = fields
          .filter((field) => field.getName() === name)
          .map((field) => field.getInitializerOrThrow().getText());
        expect(values, name).toHaveLength(count);
        expect(new Set(values).size, name).toBe(count);
      }
    },
  );

  it("generates a full Data-Scope module in-process, wires integration files idempotently, and emits zero forbidden UI elements", () => {
    const tmpRoot = createTempRepoFixture();
    const formatSpy = vi.fn();
    const routeGenSpy = vi.fn();

    const input = {
      name: "workOrders",
      label: "工单管理",
      labelEn: "Work order",
      labelJa: "作業指示",
      fieldLabels: '{"title":{"zh-CN":"标题","en-US":"Title","ja-JP":"件名"}}',
      group: "biz",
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
    expect(firstRun.generatedFiles).toContain(
      resolve(tmpRoot, "apps/admin/tests/components/biz/work-orders.agent.test.tsx"),
    );
    expect(firstRun.generatedFiles).toHaveLength(12);
    expect(firstRun.wiredFiles).toHaveLength(14);
    expect(formatSpy).toHaveBeenCalledTimes(1);
    expect(routeGenSpy).toHaveBeenCalledWith(tmpRoot);

    const routeRegistry = readFileSync(resolve(tmpRoot, "apps/api/src/app-routes.ts"), "utf8");
    expect(routeRegistry).toContain(
      'import { createWorkOrdersRoute, workOrdersRouteContracts } from "./modules/work-orders/route";',
    );
    expect(routeRegistry).toContain(
      "{ contracts: workOrdersRouteContracts, bind: createWorkOrdersRoute },",
    );
    const apiRoute = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/work-orders/route.ts"),
      "utf8",
    );
    expect(apiRoute).toContain("export const workOrdersRouteContracts");
    expect(
      apiRoute.slice(0, apiRoute.indexOf("export function createWorkOrdersRoute")),
    ).not.toContain("runtime.protect");

    // Re-running the scaffolder keeps existing Permission and Locale registrations.
    const permissionsIndexAfterFirst = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions/index.ts"),
      "utf8",
    );
    const permissionModuleSrc = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions/work-orders.ts"),
      "utf8",
    );
    const secondRun = scaffoldModule(input, {
      targetRoot: tmpRoot,
      postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() },
    });
    expect(secondRun.wiredFiles).toHaveLength(0);
    expect(readFileSync(resolve(tmpRoot, "packages/shared/src/permissions/index.ts"), "utf8")).toBe(
      permissionsIndexAfterFirst,
    );

    // Verify DIR precedes MENU precedes ACTION in generated modular permission file
    const dirIdx = permissionModuleSrc.indexOf("code: WORK_ORDERS_PERMISSIONS.BIZ,");
    const menuIdx = permissionModuleSrc.indexOf(
      "code: WORK_ORDERS_PERMISSIONS.BIZ_WORK_ORDER_LIST,",
    );
    const createIdx = permissionModuleSrc.indexOf(
      "code: WORK_ORDERS_PERMISSIONS.BIZ_WORK_ORDER_CREATE,",
    );
    expect(dirIdx).toBeGreaterThan(-1);
    expect(dirIdx).toBeLessThan(menuIdx);
    expect(menuIdx).toBeLessThan(createIdx);
    expect(permissionModuleSrc).toContain('{ value: "biz:work-order:" }');
    expect(permissionsIndexAfterFirst).toContain("workOrdersPermissionModule");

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
    expect(pageSrc).toContain("rowLabel:");
    expect(pageSrc).toContain("<ConfirmActionDialog");
    expect(pageSrc).toContain("requirePermission");
    expect(dialogSrc).toContain("<form.Dialog");
    expect(dialogSrc).toContain("DateTimePicker");
    // The DateTimePicker formats with no offset, so only user edits may replace the stored instant.
    expect(dialogSrc).toContain('publishedAt: editing?.publishedAt ?? ""');
    expect(dialogSrc).toContain("publishedAt: value.publishedAt || null");
    expect(dialogSrc).toContain('field.handleChange(parseDateTimeInput(next, timezone) ?? "")');
    expect(dialogSrc).toContain("<field.Number");
    expect(dialogSrc).toContain("<field.Department");
    expect(pageSrc).toContain('useTranslations("workOrders")');
    expect(dialogSrc).toContain("formValidation(workOrderFormSchema)");
    expect(serviceSrc).toContain('DomainError.conflict("errors.recordValueExists"');
    expect(serviceSrc).toContain('extractPgErrorCode(error) === "23505"');
    expect(pageSrc).toContain('preferenceKey="biz-work-orders"');
    expect(pageSrc).toContain('t("options.status.draft")');
    expect(
      existsSync(resolve(tmpRoot, "apps/api/tests/unit/modules/work-orders.schema.test.ts")),
    ).toBe(true);
    for (const [locale, label] of [
      ["zh-CN", "工单管理"],
      ["en-US", "Work order"],
      ["ja-JP", "作業指示"],
    ]) {
      const shared = readFileSync(
        resolve(tmpRoot, `packages/shared/src/i18n/messages/${locale}.ts`),
        "utf8",
      );
      expect(shared).toContain(`[PERMISSIONS.BIZ_WORK_ORDER_LIST]: "${label}"`);
      expect(shared).toContain(`"biz:work-order:": "${label}"`);
      const admin = readFileSync(
        resolve(tmpRoot, `apps/admin/src/i18n/messages/${locale}/work-orders.ts`),
        "utf8",
      );
      expect(admin).toContain(label);
    }
    expect(
      readFileSync(resolve(tmpRoot, "apps/admin/src/i18n/messages/ja-JP/work-orders.ts"), "utf8"),
    ).toContain("件名");
    expect(readFileSync(resolve(tmpRoot, "apps/admin/src/lib/layout/menu.ts"), "utf8")).toContain(
      '"kwWorkOrders"',
    );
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
        labelEn: "File record",
        labelJa: "ファイルレコード",
        group: "system",
      },
      { targetRoot: REPO_ROOT },
    );
    expect(filesPlan.context.enableDataScope).toBe(true);
    expect(filesPlan.context.tableExport).toBe("sysFiles");
    expect(filesPlan.files).toHaveLength(11); // Does not regenerate DB schema

    // 2. Existing table with imported enums (`sysNotices`) and actor FK exclusion (`sysConfigs`)
    const noticesPlan = planModuleScaffold(
      {
        schemaSource: "existing",
        sourceSchemaFile: "packages/db/src/schema/notices.ts",
        sourceTableExport: "sysNotices",
        name: "noticeItems",
        label: "公告项",
        labelEn: "Notice item",
        labelJa: "お知らせ項目",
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
        labelEn: "Configuration record",
        labelJa: "設定レコード",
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

    // Existing DIR group (`SYSTEM`) attaches MENU directly under `systemPermissionModule.permissions.SYSTEM`
    const permModuleSrc = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions/config-audits.ts"),
      "utf8",
    );
    expect(permModuleSrc).toContain("parentCode: systemPermissionModule.permissions.SYSTEM,");
    expect(permModuleSrc).toContain("code: CONFIG_AUDITS_PERMISSIONS.SYSTEM_CONFIG_AUDIT_LIST,");
    expect(
      readFileSync(resolve(tmpRoot, "packages/shared/src/permissions/index.ts"), "utf8"),
    ).toContain("configAuditsPermissionModule");
  });

  it("requires an explicit value for an existing enum starting with an empty string", async () => {
    const root = createTempRepoFixture();
    const sourceSchemaFile = "packages/db/src/schema/tickets.ts";
    writeFileSync(
      resolve(root, sourceSchemaFile),
      `
      import { boolean, pgTable, serial, text } from "drizzle-orm/pg-core";
      export const tickets = pgTable("tickets", {
        id: serial("id").primaryKey(),
        status: text("status", { enum: ["", "active"] }).notNull(),
        archived: boolean("archived").notNull(),
      });
    `,
    );
    scaffoldModule(
      {
        name: "tickets",
        label: "工单",
        labelEn: "Ticket",
        labelJa: "チケット",
        group: "biz",
        schemaSource: "existing",
        sourceSchemaFile,
        wireIntegrationPoints: false,
        runRouteGen: false,
      },
      { targetRoot: root, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
    );

    const api = resolve(root, "apps/api");
    symlinkSync(resolve(REPO_ROOT, "apps/api/src/lib"), resolve(api, "src/lib"), "junction");
    symlinkSync(
      resolve(REPO_ROOT, "apps/api/node_modules"),
      resolve(api, "node_modules"),
      "junction",
    );
    const { createTicketBodySchema, updateTicketBodySchema } = await import(
      resolve(api, "src/modules/tickets/schema.ts")
    );
    expect(createTicketBodySchema.safeParse({}).success).toBe(false);
    expect(createTicketBodySchema.parse({ status: "" })).toEqual({ status: "", archived: false });
    expect(updateTicketBodySchema.parse({})).toEqual({});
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

  it("rejects missing Locale labels before writing generated or wired files", () => {
    const tmpRoot = createTempRepoFixture();
    const permissions = resolve(tmpRoot, "packages/shared/src/permissions/index.ts");
    const before = readFileSync(permissions, "utf8");
    expect(() =>
      scaffoldModule(
        { name: "projects", label: "项目", labelEn: "Project" },
        { targetRoot: tmpRoot },
      ),
    ).toThrow(/Module requires zh-CN, en-US, and ja-JP labels/);
    expect(readFileSync(permissions, "utf8")).toBe(before);
    expect(existsSync(resolve(tmpRoot, "apps/api/src/modules/projects"))).toBe(false);
  });

  it("supports non-string unique keys, decimal/numeric/real/doublePrecision columns, optional booleans, and :label= modifiers", () => {
    const tmpRoot = createTempRepoFixture();

    scaffoldModule(
      {
        name: "priceQuotes",
        label: "报价单",
        labelEn: "Price quote",
        labelJa: "見積書",
        group: "biz",
        schemaSource: "new",
        fields:
          "serialNo:number:required:unique:label=序列号,unitPrice:numeric:required,discountRate:real,taxTotal:doublePrecision,isApproved:boolean:optional,status:enum(draft|published):required",
        runRouteGen: false,
      },
      { targetRoot: tmpRoot, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
    );

    const dbSchemaSrc = readFileSync(
      resolve(tmpRoot, "packages/db/src/schema/price-quotes.ts"),
      "utf8",
    );
    expect(dbSchemaSrc).toContain('numeric("unit_price", { mode: "number" }).notNull()');
    expect(dbSchemaSrc).toContain('real("discount_rate")');
    expect(dbSchemaSrc).toContain('doublePrecision("tax_total")');
    expect(dbSchemaSrc).toContain('isApproved: boolean("is_approved"),');
    expect(dbSchemaSrc).not.toContain('boolean("is_approved").notNull()');

    const apiSchemaSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/price-quotes/schema.ts"),
      "utf8",
    );
    expect(apiSchemaSrc).toContain("serialNo: z.number().int()");
    expect(apiSchemaSrc).toContain("unitPrice: z.number(),");
    expect(apiSchemaSrc).toContain("discountRate: z.number().nullable()");

    const serviceSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/price-quotes/service.ts"),
      "utf8",
    );
    expect(serviceSrc).not.toContain("input.serialNo.trim()");
    expect(serviceSrc).toContain("const normalizedSerialNo = input.serialNo;");
    expect(serviceSrc).toContain('extractPgErrorCode(error) === "23505"');

    const zhMessages = readFileSync(
      resolve(tmpRoot, "apps/admin/src/i18n/messages/zh-CN/price-quotes.ts"),
      "utf8",
    );
    expect(zhMessages).toContain('"serialNo": "序列号"');
    expect(zhMessages).toContain('"draft": "草稿"');
    expect(zhMessages).toContain('"published": "已发布"');

    const dialogSrc = readFileSync(
      resolve(tmpRoot, "apps/admin/src/components/biz/price-quote-form-dialog.tsx"),
      "utf8",
    );
    // Optional boolean preserves null instead of silently coercing to false
    expect(dialogSrc).toContain('isApproved: z.enum(["", "true", "false"])');
    expect(dialogSrc).toContain(
      'isApproved: value.isApproved === "true" ? true : value.isApproved === "false" ? false : null',
    );
  });

  it("shares the DIR permission when generating multiple modules under the same custom group", () => {
    const tmpRoot = createTempRepoFixture();
    scaffoldModule(
      {
        name: "projects",
        label: "项目",
        labelEn: "Project",
        labelJa: "プロジェクト",
        group: "biz",
        fields: "title:string:required",
        runRouteGen: false,
      },
      { targetRoot: tmpRoot, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
    );
    scaffoldModule(
      {
        name: "contracts",
        label: "合同",
        labelEn: "Contract",
        labelJa: "契約",
        group: "biz",
        fields: "title:string:required",
        runRouteGen: false,
      },
      { targetRoot: tmpRoot, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
    );

    const projectsPerm = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions/projects.ts"),
      "utf8",
    );
    const contractsPerm = readFileSync(
      resolve(tmpRoot, "packages/shared/src/permissions/contracts.ts"),
      "utf8",
    );
    expect(projectsPerm).toContain('BIZ: "biz"');
    expect(contractsPerm).not.toContain('BIZ: "biz"');
    expect(contractsPerm).toContain('import { projectsPermissionModule } from "./projects";');
    expect(contractsPerm).toContain("parentCode: projectsPermissionModule.permissions.BIZ,");
  });

  it("respects Drizzle numeric default string mode, numeric mode:number, real, and doublePrecision when deriving from an existing schema", () => {
    const tmpRoot = createTempRepoFixture();
    const sourceSchemaFile = "packages/db/src/schema/invoices.ts";
    writeFileSync(
      resolve(tmpRoot, sourceSchemaFile),
      `
      import { decimal, doublePrecision, numeric, pgTable, real, serial, text } from "drizzle-orm/pg-core";
      export const invoices = pgTable("invoices", {
        id: serial("id").primaryKey(),
        invoiceNo: text("invoice_no").notNull(),
        listPrice: numeric("list_price", { precision: 12, scale: 2 }).notNull().unique(),
        grossAmount: decimal("gross_amount", { precision: 12, scale: 2 }),
        unitPrice: numeric("unit_price", { precision: 12, scale: 2, mode: "number" }).notNull().unique(),
        discountRate: real("discount_rate"),
        taxTotal: doublePrecision("tax_total"),
      });
    `,
    );

    scaffoldModule(
      {
        name: "invoices",
        label: "发票",
        labelEn: "Invoice",
        labelJa: "請求書",
        group: "biz",
        schemaSource: "existing",
        sourceSchemaFile,
        wireIntegrationPoints: false,
        runRouteGen: false,
      },
      { targetRoot: tmpRoot, postHooks: { formatFiles: vi.fn(), generateRoutes: vi.fn() } },
    );

    const apiSchemaSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/invoices/schema.ts"),
      "utf8",
    );
    expect(apiSchemaSrc).toContain("listPrice: z.string(),");
    expect(apiSchemaSrc).toContain("grossAmount: z.string().nullable(),");
    expect(apiSchemaSrc).toContain("unitPrice: z.number(),");
    expect(apiSchemaSrc).toContain("discountRate: z.number().nullable(),");
    expect(apiSchemaSrc).toContain("taxTotal: z.number().nullable(),");

    const serviceSrc = readFileSync(
      resolve(tmpRoot, "apps/api/src/modules/invoices/service.ts"),
      "utf8",
    );
    expect(serviceSrc).toContain("const normalizedListPrice = input.listPrice.trim();");
    expect(serviceSrc).not.toContain("input.unitPrice.trim()");
    expect(serviceSrc).toContain("const normalizedUnitPrice = input.unitPrice;");
    // Only text columns join ILIKE keyword search; PostgreSQL numeric/decimal columns are excluded
    expect(serviceSrc).toContain("schema.invoices.invoiceNo");
    const keywordCallMatch = /matchesKeyword\(([\s\S]*?)\)/.exec(serviceSrc);
    expect(keywordCallMatch?.[1]).toContain("schema.invoices.invoiceNo");
    expect(keywordCallMatch?.[1]).not.toContain("schema.invoices.listPrice");
    expect(keywordCallMatch?.[1]).not.toContain("schema.invoices.grossAmount");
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
        "项目",
        "--labelEn",
        "Project",
        "--labelJa",
        "プロジェクト",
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
