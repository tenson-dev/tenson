import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { DEFAULT_FIELDS_DSL, type FieldDescriptor, parseFieldsDsl } from "./field-parser";
import {
  buildModuleNaming,
  toCamelCase,
  toKebabCase,
  toSnakeCase,
  toUpperSnakeCase,
} from "./naming";
import {
  listSchemaFiles,
  parseDrizzleSchemaFile,
  type ParsedTableInfo,
  resolveSchemaFilePath,
} from "./schema-parser";
import {
  wireAdminMenuFile,
  wireAdminQueryKeysFile,
  wireApiAppFile,
  wirePermissionsFile,
  wireSchemaIndex,
  type WiringContext,
} from "./wiring";

export interface PlopPromptConfig {
  type: string;
  name: string;
  message: string | ((answers: Record<string, unknown>) => string);
  default?: unknown;
  choices?: unknown;
  when?: (answers: Record<string, unknown>) => boolean;
  validate?: (value: string) => boolean | string;
}

export interface PlopActionConfig {
  type: string | ((answers: Record<string, unknown>) => string | Promise<string>);
  path?: string;
  templateFile?: string;
  force?: boolean;
  data?: Record<string, unknown>;
}

export interface PlopGeneratorConfig {
  description: string;
  prompts: PlopPromptConfig[] | (() => Promise<Record<string, unknown>>);
  actions: (
    answers?: Record<string, unknown>,
  ) => Array<PlopActionConfig | ((answers: Record<string, unknown>) => string | Promise<string>)>;
}

export interface PlopApi {
  setHelper: (name: string, fn: (...args: never[]) => unknown) => void;
  setActionType: (
    name: string,
    fn: (
      answers: Record<string, unknown>,
      config: Record<string, unknown>,
      plop: PlopApi,
    ) => string | Promise<string>,
  ) => void;
  setGenerator: (name: string, config: PlopGeneratorConfig) => void;
  getPlopfilePath: () => string;
}

export interface ModuleGeneratorAnswers {
  name?: string;
  label?: string;
  group?: string;
  groupLabel?: string;
  permissionPrefix?: string;
  enableDataScope?: boolean | string;
  schemaSource?: "new" | "existing";
  sourceSchemaFile?: string;
  sourceTableExport?: string;
  fields?: string;
  wireIntegrationPoints?: boolean | string;
  runRouteGen?: boolean | string;
  dest?: string;
}

export interface EnrichedFieldDescriptor extends FieldDescriptor {
  readonly firstEnumValue: string;
}

export interface ModuleContext extends WiringContext {
  readonly schemaSource: "new" | "existing";
  readonly enableDataScope: boolean;
  readonly tableName: string;
  readonly idIsText: boolean;
  readonly hasDeptId: boolean;
  readonly deptIdRequired: boolean;
  readonly hasCreatedBy: boolean;
  readonly hasCreatedAt: boolean;
  readonly hasUpdatedAt: boolean;
  readonly fields: readonly EnrichedFieldDescriptor[];
  readonly enumFields: readonly EnrichedFieldDescriptor[];
  readonly searchableFields: readonly EnrichedFieldDescriptor[];
  readonly hasSearchableField: boolean;
  readonly hasMultipleSearchableFields: boolean;
  readonly firstSearchableField: string;
  readonly filterableFields: readonly EnrichedFieldDescriptor[];
  readonly filterableFieldNames: readonly string[];
  readonly hasFilterableField: boolean;
  readonly hasEnumFilterField: boolean;
  readonly hasBooleanFilterField: boolean;
  readonly hasBadgeField: boolean;
  readonly needsFormatDateTime: boolean;
  readonly uniqueFields: readonly EnrichedFieldDescriptor[];
  readonly hasUniqueField: boolean;
  readonly sortableBusinessFields: readonly EnrichedFieldDescriptor[];
  readonly sortableFieldNames: readonly string[];
  readonly defaultSortBy: string;
  readonly hasBooleanField: boolean;
  readonly hasIntegerField: boolean;
  readonly hasBigintOrId: boolean;
  readonly hasNumberField: boolean;
  readonly hasStringField: boolean;
  readonly hasTextField: boolean;
  readonly hasEnumField: boolean;
  readonly hasDatetimeField: boolean;
  readonly wireIntegrationPoints: boolean;
  readonly runRouteGen: boolean;
}

const KNOWN_GROUP_LABELS: Record<string, string> = {
  system: "系统管理",
  log: "日志管理",
  monitor: "系统监控",
  biz: "业务管理",
};

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function parseBooleanOption(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "y") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "n") return false;
  }
  return fallback;
}

export function parseCliArgs(argv: readonly string[]): Record<string, string | boolean> {
  const parsed: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token || !token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx).trim();
      const val = token.slice(eqIdx + 1);
      if (key) parsed[key] = val;
      continue;
    }
    const key = token.slice(2).trim();
    if (!key) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      parsed[key] = next;
      i += 1;
    } else {
      parsed[key] = true;
    }
  }
  return parsed;
}

function resolveGroupInfo(
  rawGroup: string | undefined,
  rawGroupLabel: string | undefined,
): { group: string; groupUpper: string; groupLabel: string } {
  const group = toKebabCase(rawGroup && rawGroup.trim().length > 0 ? rawGroup : "biz");
  const groupUpper = toUpperSnakeCase(group);
  const groupLabel =
    rawGroupLabel && rawGroupLabel.trim().length > 0
      ? rawGroupLabel.trim()
      : (KNOWN_GROUP_LABELS[group] ?? `${group}管理`);
  return { group, groupUpper, groupLabel };
}

function buildPermissionNames(
  rawPrefix: string | undefined,
  group: string,
  kebabSingular: string,
): { permissionPrefix: string; permissionConstBase: string } {
  const permissionPrefix =
    rawPrefix && rawPrefix.trim().length > 0
      ? rawPrefix.trim().toLowerCase()
      : `${group}:${kebabSingular}`;
  const permissionConstBase = permissionPrefix
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  return { permissionPrefix, permissionConstBase };
}

export function buildModuleContext(
  answers: ModuleGeneratorAnswers,
  repoRoot: string,
): ModuleContext {
  const schemaSource: "new" | "existing" = answers.schemaSource === "existing" ? "existing" : "new";

  let parsedTable: ParsedTableInfo | null = null;
  if (schemaSource === "existing") {
    const rawFile = answers.sourceSchemaFile;
    if (!rawFile || rawFile.trim().length === 0) {
      throw new Error("sourceSchemaFile is required when schemaSource is 'existing'");
    }
    const absFile = resolveSchemaFilePath(repoRoot, rawFile.trim());
    const tables = parseDrizzleSchemaFile(absFile);
    if (tables.length === 0) {
      throw new Error(`No exported pgTable definitions found in ${absFile}`);
    }
    if (answers.sourceTableExport && answers.sourceTableExport.trim().length > 0) {
      const target = tables.find((t) => t.exportName === answers.sourceTableExport?.trim());
      if (!target) {
        throw new Error(
          `Exported table "${answers.sourceTableExport}" not found in ${absFile}. Available: ${tables.map((t) => t.exportName).join(", ")}`,
        );
      }
      parsedTable = target;
    } else {
      parsedTable = tables[0] ?? null;
    }
  }

  const rawName =
    answers.name && answers.name.trim().length > 0
      ? answers.name.trim()
      : parsedTable
        ? parsedTable.exportName.replace(/^sys/, "")
        : "";
  if (!rawName) {
    throw new Error("Module name (--name) is required");
  }

  const naming = buildModuleNaming(rawName);
  const label =
    answers.label && answers.label.trim().length > 0 ? answers.label.trim() : naming.pascalSingular;

  const { group, groupUpper, groupLabel } = resolveGroupInfo(answers.group, answers.groupLabel);
  const { permissionPrefix, permissionConstBase } = buildPermissionNames(
    answers.permissionPrefix,
    group,
    naming.kebabSingular,
  );

  const rawFields = parsedTable ? [...parsedTable.businessFields] : parseFieldsDsl(answers.fields);

  const fields: EnrichedFieldDescriptor[] = rawFields.map((field) => ({
    ...field,
    firstEnumValue: field.enumValues[0] ?? "",
  }));

  const enableDataScope =
    answers.enableDataScope !== undefined
      ? parseBooleanOption(answers.enableDataScope, false)
      : parsedTable
        ? parsedTable.enableDataScope
        : false;

  const hasDeptId = parsedTable ? parsedTable.hasDeptId : enableDataScope;
  const deptIdCol = parsedTable?.columns.find((col) => col.propertyName === "deptId");
  const deptIdRequired = parsedTable ? !(deptIdCol?.nullable ?? true) : enableDataScope;
  const hasCreatedBy = parsedTable ? parsedTable.hasCreatedBy : true;
  const hasCreatedAt = parsedTable ? parsedTable.hasCreatedAt : true;
  const hasUpdatedAt = parsedTable ? parsedTable.hasUpdatedAt : true;
  const idIsText = parsedTable ? parsedTable.idColumn?.drizzleFn === "text" : false;

  if (enableDataScope && (!hasDeptId || !hasCreatedBy)) {
    throw new Error(
      `Existing table "${parsedTable?.exportName}" must define both "deptId" and "createdBy" columns to enable Data Scope`,
    );
  }

  const enumFields = fields.filter((f) => f.kind === "enum");
  const searchableFields = fields.filter((f) => f.searchable);
  const filterableFields = fields.filter(
    (f) => f.filterable && (f.kind === "enum" || f.kind === "boolean"),
  );
  const uniqueFields = fields.filter((f) => f.unique);
  const sortableBusinessFields = fields.filter((f) => f.sortable);

  const sortableFieldNames = [
    ...sortableBusinessFields.map((f) => f.name),
    ...(hasCreatedAt ? ["createdAt"] : []),
    ...(hasUpdatedAt ? ["updatedAt"] : []),
    "id",
  ];
  const defaultSortBy = hasUpdatedAt ? "updatedAt" : hasCreatedAt ? "createdAt" : "id";

  const tablePrefix =
    group === "system" || group === "log" || group === "monitor" ? "sys" : toCamelCase(group);
  const tableSnakePrefix =
    group === "system" || group === "log" || group === "monitor" ? "sys" : toSnakeCase(group);

  const tableExport = parsedTable ? parsedTable.exportName : `${tablePrefix}${naming.pascalPlural}`;
  const tableName = parsedTable
    ? parsedTable.tableName
    : `${tableSnakePrefix}_${naming.snakePlural}`;

  return {
    ...naming,
    schemaSource,
    enableDataScope,
    label,
    group,
    groupLabel,
    groupUpper,
    permissionPrefix,
    permissionConstBase,
    routePath: `/${group}/${naming.kebabPlural}`,
    apiBasePath: `/api/${naming.kebabPlural}`,
    tableExport,
    tableName,
    rowTypeName: `${naming.pascalSingular}Row`,
    newRowTypeName: `New${naming.pascalSingular}Row`,
    idIsText,
    hasDeptId,
    deptIdRequired,
    hasCreatedBy,
    hasCreatedAt,
    hasUpdatedAt,
    fields,
    enumFields,
    searchableFields,
    hasSearchableField: searchableFields.length > 0,
    hasMultipleSearchableFields: searchableFields.length > 1,
    firstSearchableField: searchableFields[0]?.name ?? "",
    filterableFields,
    filterableFieldNames: filterableFields.map((f) => f.name),
    hasFilterableField: filterableFields.length > 0,
    hasEnumFilterField: filterableFields.some((f) => f.kind === "enum"),
    hasBooleanFilterField: filterableFields.some((f) => f.kind === "boolean"),
    hasBadgeField: fields.some((f) => f.kind === "enum" || f.kind === "boolean"),
    needsFormatDateTime: hasCreatedAt || hasUpdatedAt || fields.some((f) => f.kind === "datetime"),
    uniqueFields,
    hasUniqueField: uniqueFields.length > 0,
    sortableBusinessFields,
    sortableFieldNames,
    defaultSortBy,
    hasBooleanField: fields.some((f) => f.kind === "boolean"),
    hasIntegerField: fields.some((f) => f.pgType === "integer"),
    hasBigintOrId: true,
    hasNumberField: fields.some((f) => f.kind === "number"),
    hasStringField: fields.some((f) => f.kind === "string"),
    hasTextField: fields.some((f) => f.kind === "text"),
    hasEnumField: enumFields.length > 0,
    hasDatetimeField: fields.some((f) => f.kind === "datetime"),
    wireIntegrationPoints: parseBooleanOption(answers.wireIntegrationPoints, true),
    runRouteGen: parseBooleanOption(answers.runRouteGen, true),
  };
}

function wireFile(absPath: string, transform: (source: string) => string): string {
  if (!existsSync(absPath)) {
    throw new Error(`Expected integration file does not exist: ${absPath}`);
  }
  const current = readFileSync(absPath, "utf8");
  const next = transform(current);
  if (next !== current) {
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, next, "utf8");
    return `wired ${absPath}`;
  }
  return `unchanged ${absPath}`;
}

export function registerModuleGenerator(
  plop: PlopApi,
  options: { destBasePath?: string; templateDir?: string; argv?: readonly string[] } = {},
) {
  const cliArgs = parseCliArgs(options.argv ?? process.argv.slice(2));
  const isCliBypass = Boolean(cliArgs.name || cliArgs.sourceSchemaFile);
  const templateDir = options.templateDir ?? resolve(import.meta.dirname, "templates");

  const resolveTargetRoot = (answers: Record<string, unknown>): string => {
    const destOverride =
      (typeof answers.dest === "string" && answers.dest) ||
      (typeof cliArgs.dest === "string" && cliArgs.dest) ||
      options.destBasePath;
    return destOverride ? resolve(destOverride) : plop.getPlopfilePath();
  };

  plop.setHelper("eq", (a: unknown, b: unknown) => a === b);
  plop.setHelper("ne", (a: unknown, b: unknown) => a !== b);
  plop.setHelper("or", (...args: unknown[]) => args.slice(0, -1).some(Boolean));
  plop.setHelper("and", (...args: unknown[]) => args.slice(0, -1).every(Boolean));
  plop.setHelper("joinQuoted", (values: unknown) =>
    Array.isArray(values) ? values.map((item) => JSON.stringify(item)).join(", ") : "",
  );
  plop.setHelper("joinQuotedUnion", (values: unknown) =>
    Array.isArray(values) ? values.map((item) => JSON.stringify(item)).join(" | ") : "",
  );

  plop.setActionType("wire-module", async (answers, config) => {
    const prebuiltCtx = (config?.data as { ctx?: ModuleContext } | undefined)?.ctx;
    const mergedAnswers: ModuleGeneratorAnswers = {
      ...cliArgs,
      ...answers,
    };
    const targetRoot = resolveTargetRoot(mergedAnswers as Record<string, unknown>);
    const ctx = prebuiltCtx ?? buildModuleContext(mergedAnswers, targetRoot);

    if (!ctx.wireIntegrationPoints) {
      return "Skipped integration wiring (wireIntegrationPoints=false)";
    }

    const touched: string[] = [];
    const results: string[] = [];

    if (ctx.schemaSource === "new") {
      const schemaIndexPath = resolve(targetRoot, "packages/db/src/schema/index.ts");
      results.push(wireFile(schemaIndexPath, (src) => wireSchemaIndex(src, ctx)));
      touched.push(
        resolve(targetRoot, `packages/db/src/schema/${ctx.kebabPlural}.ts`),
        schemaIndexPath,
      );
    }

    const permPath = resolve(targetRoot, "packages/shared/src/permissions.ts");
    results.push(wireFile(permPath, (src) => wirePermissionsFile(src, ctx)));
    touched.push(permPath);

    const appPath = resolve(targetRoot, "apps/api/src/app.ts");
    results.push(wireFile(appPath, (src) => wireApiAppFile(src, ctx)));
    touched.push(appPath);

    const menuPath = resolve(targetRoot, "apps/admin/src/lib/menu.ts");
    results.push(wireFile(menuPath, (src) => wireAdminMenuFile(src, ctx)));
    touched.push(menuPath);

    const queryKeysPath = resolve(targetRoot, "apps/admin/src/lib/query-keys.ts");
    results.push(wireFile(queryKeysPath, (src) => wireAdminQueryKeysFile(src, ctx)));
    touched.push(queryKeysPath);

    touched.push(
      resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/schema.ts`),
      resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/service.ts`),
      resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/route.ts`),
      resolve(targetRoot, `apps/admin/src/routes/_dashboard/${ctx.group}/${ctx.kebabPlural}.tsx`),
      resolve(
        targetRoot,
        `apps/admin/src/components/${ctx.group}/${ctx.kebabSingular}-form-dialog.tsx`,
      ),
    );

    const oxfmtBin = resolve(targetRoot, "node_modules/.bin/oxfmt");
    if (existsSync(oxfmtBin)) {
      execFileSync(oxfmtBin, ["--write", ...touched], {
        cwd: targetRoot,
        stdio: "pipe",
      });
    }

    const adminPkgPath = resolve(targetRoot, "apps/admin/package.json");
    const rootNodeModules = resolve(targetRoot, "node_modules");
    if (ctx.runRouteGen && existsSync(adminPkgPath) && existsSync(rootNodeModules)) {
      execFileSync("pnpm", ["--filter", "admin", "generate-routes"], {
        cwd: targetRoot,
        stdio: "pipe",
      });
      results.push("ran pnpm --filter admin generate-routes");
    }

    return results.join("; ");
  });

  const repoRootForPrompts = options.destBasePath ?? plop.getPlopfilePath();

  plop.setGenerator("module", {
    description: "Generate a full-stack business module vertical slice (DB + API + Shared + Admin)",
    prompts: isCliBypass
      ? async () => ({})
      : [
          {
            type: "list",
            name: "schemaSource",
            message: "Select schema source:",
            choices: [
              { name: "Create a new Drizzle table schema", value: "new" },
              {
                name: "Derive from an existing packages/db/src/schema/*.ts table",
                value: "existing",
              },
            ],
            default: "new",
          },
          {
            type: "list",
            name: "sourceSchemaFile",
            message: "Select existing Drizzle schema file:",
            choices: () => listSchemaFiles(repoRootForPrompts),
            when: (answers) => answers.schemaSource === "existing",
          },
          {
            type: "list",
            name: "sourceTableExport",
            message: "Select exported pgTable:",
            choices: (answers: Record<string, unknown>) => {
              const file = asString(answers.sourceSchemaFile);
              return parseDrizzleSchemaFile(file).map((tbl) => ({
                name: `${tbl.exportName} (${tbl.tableName})`,
                value: tbl.exportName,
              }));
            },
            when: (answers) =>
              answers.schemaSource === "existing" &&
              typeof answers.sourceSchemaFile === "string" &&
              parseDrizzleSchemaFile(answers.sourceSchemaFile).length > 1,
          },
          {
            type: "input",
            name: "name",
            message: "Module English name (e.g. projects, workOrders):",
            validate: (value) => (value.trim().length > 0 ? true : "Module name is required"),
          },
          {
            type: "input",
            name: "label",
            message: "Module display label (e.g. 项目管理):",
            validate: (value) => (value.trim().length > 0 ? true : "Display label is required"),
          },
          {
            type: "input",
            name: "group",
            message: "Menu group slug (e.g. biz, system, log, monitor):",
            default: "biz",
          },
          {
            type: "input",
            name: "groupLabel",
            message: "Display label for new menu group:",
            default: (answers: Record<string, unknown>) => `${asString(answers.group, "biz")}管理`,
            when: (answers) => !Object.hasOwn(KNOWN_GROUP_LABELS, asString(answers.group)),
          },
          {
            type: "input",
            name: "permissionPrefix",
            message: "Permission prefix (default <group>:<singular>):",
            default: (answers: Record<string, unknown>) => {
              const group = toKebabCase(asString(answers.group, "biz"));
              const naming = buildModuleNaming(asString(answers.name, "item"));
              return `${group}:${naming.kebabSingular}`;
            },
          },
          {
            type: "input",
            name: "fields",
            message: `Fields DSL (e.g. ${DEFAULT_FIELDS_DSL}):`,
            default: DEFAULT_FIELDS_DSL,
            when: (answers) => answers.schemaSource !== "existing",
          },
          {
            type: "confirm",
            name: "enableDataScope",
            message: "Enable five-level Data Scope (deptId + createdBy)?",
            default: (answers: Record<string, unknown>) => {
              if (
                answers.schemaSource === "existing" &&
                typeof answers.sourceSchemaFile === "string"
              ) {
                const tables = parseDrizzleSchemaFile(answers.sourceSchemaFile);
                const selected = answers.sourceTableExport
                  ? tables.find((t) => t.exportName === answers.sourceTableExport)
                  : tables[0];
                return selected?.enableDataScope ?? false;
              }
              return true;
            },
          },
          {
            type: "confirm",
            name: "wireIntegrationPoints",
            message: "Wire permissions, API app routes, Admin menu & query-keys automatically?",
            default: true,
          },
        ],
    actions(rawAnswers = {}) {
      const merged: ModuleGeneratorAnswers = {
        ...cliArgs,
        ...rawAnswers,
      };
      const targetRoot = resolveTargetRoot(merged as Record<string, unknown>);
      const ctx = buildModuleContext(merged, targetRoot);

      const actionList: Array<
        PlopActionConfig | ((answers: Record<string, unknown>) => string | Promise<string>)
      > = [];

      const templateData = { ...ctx } as Record<string, unknown>;

      if (ctx.schemaSource === "new") {
        actionList.push({
          type: "add",
          path: resolve(targetRoot, `packages/db/src/schema/${ctx.kebabPlural}.ts`),
          templateFile: resolve(templateDir, "db-schema.ts.hbs"),
          force: true,
          data: templateData,
        });
      }

      actionList.push(
        {
          type: "add",
          path: resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/schema.ts`),
          templateFile: resolve(templateDir, "api-schema.ts.hbs"),
          force: true,
          data: templateData,
        },
        {
          type: "add",
          path: resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/service.ts`),
          templateFile: resolve(templateDir, "api-service.ts.hbs"),
          force: true,
          data: templateData,
        },
        {
          type: "add",
          path: resolve(targetRoot, `apps/api/src/modules/${ctx.kebabPlural}/route.ts`),
          templateFile: resolve(templateDir, "api-route.ts.hbs"),
          force: true,
          data: templateData,
        },
        {
          type: "add",
          path: resolve(
            targetRoot,
            `apps/admin/src/routes/_dashboard/${ctx.group}/${ctx.kebabPlural}.tsx`,
          ),
          templateFile: resolve(templateDir, "admin-page.tsx.hbs"),
          force: true,
          data: templateData,
        },
        {
          type: "add",
          path: resolve(
            targetRoot,
            `apps/admin/src/components/${ctx.group}/${ctx.kebabSingular}-form-dialog.tsx`,
          ),
          templateFile: resolve(templateDir, "admin-form-dialog.tsx.hbs"),
          force: true,
          data: templateData,
        },
        {
          type: "wire-module",
          data: { ctx },
        },
      );

      return actionList;
    },
  });
}

export default function (plop: PlopApi) {
  registerModuleGenerator(plop);
}
