import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { type FieldDescriptor, parseFieldsDsl } from "./field-parser";
import {
  buildModuleNaming,
  toCamelCase,
  toKebabCase,
  toSnakeCase,
  toUpperSnakeCase,
} from "./naming";
import {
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

export interface ModuleScaffoldInput {
  readonly name?: string;
  readonly label?: string;
  readonly group?: string;
  readonly groupLabel?: string;
  readonly permissionPrefix?: string;
  readonly enableDataScope?: boolean | string;
  readonly schemaSource?: "new" | "existing";
  readonly sourceSchemaFile?: string;
  readonly sourceTableExport?: string;
  readonly fields?: string;
  readonly wireIntegrationPoints?: boolean | string;
  readonly runRouteGen?: boolean | string;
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
  readonly hasNumberField: boolean;
  readonly hasStringField: boolean;
  readonly hasTextField: boolean;
  readonly hasEnumField: boolean;
  readonly hasDatetimeField: boolean;
  readonly wireIntegrationPoints: boolean;
  readonly runRouteGen: boolean;
}

export interface PlannedFileOutput {
  readonly templateFile: string;
  readonly outputPath: string;
}

export interface ModuleScaffoldPlan {
  readonly context: ModuleContext;
  readonly files: readonly PlannedFileOutput[];
}

export interface ScaffoldPostHooks {
  readonly formatFiles?: (files: readonly string[], targetRoot: string) => void;
  readonly generateRoutes?: (targetRoot: string) => void;
}

export interface ScaffoldModuleOptions {
  readonly targetRoot: string;
  readonly templateDir?: string;
  readonly postHooks?: ScaffoldPostHooks;
}

export interface ScaffoldModuleResult {
  readonly context: ModuleContext;
  readonly generatedFiles: readonly string[];
  readonly wiredFiles: readonly string[];
  readonly skippedWiring: boolean;
}

export const KNOWN_GROUP_LABELS: Record<string, string> = {
  system: "系统管理",
  log: "日志管理",
  monitor: "系统监控",
  biz: "业务管理",
};

interface HandlebarsRuntime {
  create: () => {
    registerHelper: (name: string, fn: (...args: unknown[]) => unknown) => void;
    compile: (template: string) => (data: Record<string, unknown>) => string;
  };
}

let cachedHandlebars: ReturnType<HandlebarsRuntime["create"]> | null = null;

function getHandlebars(): ReturnType<HandlebarsRuntime["create"]> {
  if (cachedHandlebars) return cachedHandlebars;
  const localRequire = createRequire(import.meta.url);
  const plopPkg = localRequire.resolve("plop/package.json");
  const plopRequire = createRequire(plopPkg);
  const nodePlopPkg = plopRequire.resolve("node-plop/package.json");
  const nodePlopRequire = createRequire(nodePlopPkg);
  const handlebars = nodePlopRequire("handlebars") as HandlebarsRuntime;

  const instance = handlebars.create();
  instance.registerHelper("eq", (a: unknown, b: unknown) => a === b);
  instance.registerHelper("ne", (a: unknown, b: unknown) => a !== b);
  instance.registerHelper("or", (...args: unknown[]) => args.slice(0, -1).some(Boolean));
  instance.registerHelper("and", (...args: unknown[]) => args.slice(0, -1).every(Boolean));
  instance.registerHelper("joinQuoted", (values: unknown) =>
    Array.isArray(values) ? values.map((item) => JSON.stringify(item)).join(", ") : "",
  );
  instance.registerHelper("joinQuotedUnion", (values: unknown) =>
    Array.isArray(values) ? values.map((item) => JSON.stringify(item)).join(" | ") : "",
  );

  cachedHandlebars = instance;
  return instance;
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

export function buildModuleContext(input: ModuleScaffoldInput, repoRoot: string): ModuleContext {
  const schemaSource: "new" | "existing" = input.schemaSource === "existing" ? "existing" : "new";

  let parsedTable: ParsedTableInfo | null = null;
  if (schemaSource === "existing") {
    const rawFile = input.sourceSchemaFile;
    if (!rawFile || rawFile.trim().length === 0) {
      throw new Error("sourceSchemaFile is required when schemaSource is 'existing'");
    }
    const absFile = resolveSchemaFilePath(repoRoot, rawFile.trim());
    const tables = parseDrizzleSchemaFile(absFile);
    if (tables.length === 0) {
      throw new Error(`No exported pgTable definitions found in ${absFile}`);
    }
    if (input.sourceTableExport && input.sourceTableExport.trim().length > 0) {
      const target = tables.find((t) => t.exportName === input.sourceTableExport?.trim());
      if (!target) {
        throw new Error(
          `Exported table "${input.sourceTableExport}" not found in ${absFile}. Available: ${tables.map((t) => t.exportName).join(", ")}`,
        );
      }
      parsedTable = target;
    } else {
      parsedTable = tables[0] ?? null;
    }
  }

  const rawName =
    input.name && input.name.trim().length > 0
      ? input.name.trim()
      : parsedTable
        ? parsedTable.exportName.replace(/^sys/, "")
        : "";
  if (!rawName) {
    throw new Error("Module name (--name) is required");
  }

  const naming = buildModuleNaming(rawName);
  const label =
    input.label && input.label.trim().length > 0 ? input.label.trim() : naming.pascalSingular;

  const { group, groupUpper, groupLabel } = resolveGroupInfo(input.group, input.groupLabel);
  const { permissionPrefix, permissionConstBase } = buildPermissionNames(
    input.permissionPrefix,
    group,
    naming.kebabSingular,
  );

  const rawFields = parsedTable ? [...parsedTable.businessFields] : parseFieldsDsl(input.fields);
  const fields: EnrichedFieldDescriptor[] = rawFields.map((field) => ({
    ...field,
    firstEnumValue: field.enumValues[0] ?? "",
  }));

  const enableDataScope =
    input.enableDataScope !== undefined
      ? parseBooleanOption(input.enableDataScope, false)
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
    hasNumberField: fields.some((f) => f.kind === "number"),
    hasStringField: fields.some((f) => f.kind === "string"),
    hasTextField: fields.some((f) => f.kind === "text"),
    hasEnumField: enumFields.length > 0,
    hasDatetimeField: fields.some((f) => f.kind === "datetime"),
    wireIntegrationPoints: parseBooleanOption(input.wireIntegrationPoints, true),
    runRouteGen: parseBooleanOption(input.runRouteGen, true),
  };
}

/**
 * Computes the complete file-generation plan for a vertical module slice without writing to disk.
 */
export function planModuleScaffold(
  input: ModuleScaffoldInput,
  options: { readonly targetRoot: string; readonly templateDir?: string },
): ModuleScaffoldPlan {
  const targetRoot = resolve(options.targetRoot);
  const templateDir = options.templateDir ?? resolve(import.meta.dirname, "templates");
  const context = buildModuleContext(input, targetRoot);

  const files: PlannedFileOutput[] = [];
  if (context.schemaSource === "new") {
    files.push({
      templateFile: resolve(templateDir, "db-schema.ts.hbs"),
      outputPath: resolve(targetRoot, `packages/db/src/schema/${context.kebabPlural}.ts`),
    });
  }

  files.push(
    {
      templateFile: resolve(templateDir, "api-schema.ts.hbs"),
      outputPath: resolve(targetRoot, `apps/api/src/modules/${context.kebabPlural}/schema.ts`),
    },
    {
      templateFile: resolve(templateDir, "api-service.ts.hbs"),
      outputPath: resolve(targetRoot, `apps/api/src/modules/${context.kebabPlural}/service.ts`),
    },
    {
      templateFile: resolve(templateDir, "api-route.ts.hbs"),
      outputPath: resolve(targetRoot, `apps/api/src/modules/${context.kebabPlural}/route.ts`),
    },
    {
      templateFile: resolve(templateDir, "admin-page.tsx.hbs"),
      outputPath: resolve(
        targetRoot,
        `apps/admin/src/routes/_dashboard/${context.group}/${context.kebabPlural}.tsx`,
      ),
    },
    {
      templateFile: resolve(templateDir, "admin-form-dialog.tsx.hbs"),
      outputPath: resolve(
        targetRoot,
        `apps/admin/src/components/${context.group}/${context.kebabSingular}-form-dialog.tsx`,
      ),
    },
  );

  return { context, files };
}

const DEFAULT_POST_HOOKS: Required<ScaffoldPostHooks> = {
  formatFiles(files, targetRoot) {
    const oxfmtBin = resolve(targetRoot, "node_modules/.bin/oxfmt");
    if (existsSync(oxfmtBin) && files.length > 0) {
      execFileSync(oxfmtBin, ["--write", ...files], {
        cwd: targetRoot,
        stdio: "pipe",
      });
    }
  },
  generateRoutes(targetRoot) {
    const adminPkgPath = resolve(targetRoot, "apps/admin/package.json");
    const rootNodeModules = resolve(targetRoot, "node_modules");
    if (existsSync(adminPkgPath) && existsSync(rootNodeModules)) {
      execFileSync("pnpm", ["--filter", "admin", "generate-routes"], {
        cwd: targetRoot,
        stdio: "pipe",
      });
    }
  },
};

function applyFileWiring(absPath: string, transform: (source: string) => string): boolean {
  if (!existsSync(absPath)) {
    throw new Error(`Expected integration file does not exist: ${absPath}`);
  }
  const current = readFileSync(absPath, "utf8");
  const next = transform(current);
  if (next !== current) {
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, next, "utf8");
    return true;
  }
  return false;
}

/**
 * Deep programmatic scaffolder: plans, renders Handlebars templates, writes vertical-slice files,
 * applies AST-based idempotent repo wiring, and invokes the configured post-hook adapter.
 */
export function scaffoldModule(
  input: ModuleScaffoldInput,
  options: ScaffoldModuleOptions,
): ScaffoldModuleResult {
  const targetRoot = resolve(options.targetRoot);
  const plan = planModuleScaffold(input, {
    targetRoot,
    templateDir: options.templateDir,
  });
  const { context, files } = plan;
  const handlebars = getHandlebars();
  const templateData = { ...context } as Record<string, unknown>;

  const generatedFiles: string[] = [];
  for (const file of files) {
    const rawTemplate = readFileSync(file.templateFile, "utf8");
    const rendered = handlebars.compile(rawTemplate)(templateData);
    mkdirSync(dirname(file.outputPath), { recursive: true });
    writeFileSync(file.outputPath, rendered, "utf8");
    generatedFiles.push(file.outputPath);
  }

  const wiredFiles: string[] = [];
  if (context.wireIntegrationPoints) {
    const wiringSteps: Array<[string, (src: string) => string]> = [
      ...(context.schemaSource === "new"
        ? ([
            [
              resolve(targetRoot, "packages/db/src/schema/index.ts"),
              (src: string) => wireSchemaIndex(src, context),
            ],
          ] as Array<[string, (src: string) => string]>)
        : []),
      [
        resolve(targetRoot, "packages/shared/src/permissions.ts"),
        (src) => wirePermissionsFile(src, context),
      ],
      [resolve(targetRoot, "apps/api/src/app.ts"), (src) => wireApiAppFile(src, context)],
      [resolve(targetRoot, "apps/admin/src/lib/menu.ts"), (src) => wireAdminMenuFile(src, context)],
      [
        resolve(targetRoot, "apps/admin/src/lib/query-keys.ts"),
        (src) => wireAdminQueryKeysFile(src, context),
      ],
    ];

    for (const [absPath, transform] of wiringSteps) {
      if (applyFileWiring(absPath, transform)) {
        wiredFiles.push(absPath);
      }
    }
  }

  const touchedFiles = Array.from(new Set([...generatedFiles, ...wiredFiles]));
  const formatFiles = options.postHooks?.formatFiles ?? DEFAULT_POST_HOOKS.formatFiles;
  const generateRoutes = options.postHooks?.generateRoutes ?? DEFAULT_POST_HOOKS.generateRoutes;

  formatFiles(touchedFiles, targetRoot);
  if (context.wireIntegrationPoints && context.runRouteGen) {
    generateRoutes(targetRoot);
  }

  return {
    context,
    generatedFiles,
    wiredFiles,
    skippedWiring: !context.wireIntegrationPoints,
  };
}
