import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

import { type Locale, SUPPORTED_LOCALES } from "@tenson/shared/i18n";

import { type FieldDescriptor, parseFieldsDsl } from "./field-parser";
import {
  buildModuleMessages,
  KNOWN_GROUP_LABELS,
  type LocalizedLabels,
  readFieldLabels,
  requireLabels,
} from "./localization";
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
  wireAdminMessagesIndex,
  wireAdminSearchMessages,
  wireSharedMessages,
  wireAdminQueryKeysFile,
  wireApiRouteRegistry,
  wirePermissionRegistryIndex,
  wireSchemaIndex,
  wireExportIndex,
  wireExcelModules,
  wireExportMessages,
  wireSharedSchema,
  wireAttachmentRegistration,
  wireTranslationRegistry,
  wireAgentTools,
  type WiringContext,
} from "./wiring";

export interface ModuleScaffoldInput {
  readonly name?: string;
  readonly label?: string;
  readonly labelEn?: string;
  readonly labelJa?: string;
  readonly group?: string;
  readonly groupLabel?: string;
  readonly groupLabelEn?: string;
  readonly groupLabelJa?: string;
  readonly permissionPrefix?: string;
  readonly enableDataScope?: boolean | string;
  readonly schemaSource?: "new" | "existing";
  readonly sourceSchemaFile?: string;
  readonly sourceTableExport?: string;
  readonly fields?: string;
  readonly attachments?: boolean | string;
  readonly withExport?: boolean | string;
  readonly withImport?: boolean | string;
  readonly withAgentTools?: boolean | string;
  readonly fieldLabels?: string;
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
  readonly fieldLabels: ReadonlyMap<string, LocalizedLabels>;
  readonly departmentFields: readonly EnrichedFieldDescriptor[];
  readonly dictFields: readonly EnrichedFieldDescriptor[];
  readonly translatableFields: readonly EnrichedFieldDescriptor[];
  readonly hasDeptField: boolean;
  readonly hasDictField: boolean;
  readonly hasDeptFilterField: boolean;
  readonly hasDictFilterField: boolean;
  readonly hasTranslations: boolean;
  readonly hasAttachments: boolean;
  readonly attachmentFields: readonly string[];
  readonly withExport: boolean;
  readonly withImport: boolean;
  readonly withAgentTools: boolean;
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
  readonly singleRecordOnly: boolean;
  readonly sortableBusinessFields: readonly EnrichedFieldDescriptor[];
  readonly sortableFieldNames: readonly string[];
  readonly defaultSortBy: string;
  readonly hasBooleanField: boolean;
  readonly hasRequiredBooleanField: boolean;
  readonly hasIntegerField: boolean;
  readonly hasIntegerLikeField: boolean;
  readonly hasNumericField: boolean;
  readonly hasRealField: boolean;
  readonly hasDoublePrecisionField: boolean;
  readonly hasNumberField: boolean;
  readonly hasStringField: boolean;
  readonly hasTextField: boolean;
  readonly existingGroupModule: string | null;
  readonly existingGroupFile: string | null;
  readonly needsFormValidation: boolean;
  readonly hasDatetimeField: boolean;
  readonly wireIntegrationPoints: boolean;
  readonly runRouteGen: boolean;
}

export interface PlannedFileOutput {
  readonly templateFile: string;
  readonly locale?: Locale;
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

function resolveGroupInfo(input: ModuleScaffoldInput) {
  const group = toKebabCase(input.group?.trim() || "biz");
  const given = [input.groupLabel, input.groupLabelEn, input.groupLabelJa];
  const groupLabels =
    given.some((label) => label !== undefined) || !Object.hasOwn(KNOWN_GROUP_LABELS, group)
      ? requireLabels(given, "Menu group")
      : KNOWN_GROUP_LABELS[group]!;
  return { group, groupUpper: toUpperSnakeCase(group), groupLabels };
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

function findExistingGroupModule(
  repoRoot: string,
  group: string,
  groupUpper: string,
  currentFileStem: string,
): { readonly moduleExport: string; readonly fileStem: string } | null {
  if (group === "system" || group === "log" || group === "monitor") {
    return { moduleExport: `${group}PermissionModule`, fileStem: group };
  }
  const permissionsDir = resolve(repoRoot, "packages/shared/src/permissions");
  if (!existsSync(permissionsDir)) return null;
  const dirKeyPattern = new RegExp(`\\b${groupUpper}\\s*:\\s*["']${group}["']`);
  const exportPattern = /export const (\w+PermissionModule)\s*=\s*definePermissionModule\(/;
  for (const entry of readdirSync(permissionsDir).toSorted()) {
    if (
      !entry.endsWith(".ts") ||
      entry === "index.ts" ||
      entry === "registry.ts" ||
      entry === `${currentFileStem}.ts`
    ) {
      continue;
    }
    const content = readFileSync(resolve(permissionsDir, entry), "utf8");
    if (!dirKeyPattern.test(content)) continue;
    const match = exportPattern.exec(content);
    if (match?.[1]) {
      return { moduleExport: match[1], fileStem: entry.slice(0, -".ts".length) };
    }
  }
  return null;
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
  const { group, groupUpper, groupLabels } = resolveGroupInfo(input);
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

  const labels = requireLabels([input.label, input.labelEn, input.labelJa], "Module");
  const enumFields = fields.filter((f) => f.kind === "enum");
  const searchableFields = fields.filter((f) => f.searchable);
  const filterableFields = fields.filter(
    (f) =>
      f.filterable &&
      (f.kind === "enum" || f.kind === "boolean" || f.kind === "dept" || f.kind === "dict"),
  );
  const departmentFields = fields.filter((f) => f.kind === "dept");
  const dictFields = fields.filter((f) => f.kind === "dict");
  const translatableFields = fields.filter((f) => f.translatable);
  const attachmentFields = parseBooleanOption(input.attachments, false)
    ? ["attachments"]
    : typeof input.attachments === "string" &&
        !["false", "0", "no", "n", ""].includes(input.attachments.trim().toLowerCase())
      ? input.attachments.split(",").map((field) => toCamelCase(field.trim()))
      : [];
  const reserved = new Set([
    "id",
    "deptId",
    "deptName",
    "createdBy",
    "createdByName",
    "createdAt",
    "updatedAt",
    "translations",
    "expected",
    "restrictedFields",
    ...fields.map((field) => field.name),
    ...departmentFields.map((field) => field.departmentName),
  ]);
  for (const field of attachmentFields) {
    if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(field) || reserved.has(field))
      throw new Error(`Invalid or duplicate Attachment Field "${field}"`);
    reserved.add(field);
  }
  const fieldLabels = readFieldLabels(input.fieldLabels, [
    ...fields,
    ...attachmentFields.map((name) => ({ name, label: name })),
  ]);
  const withExport = parseBooleanOption(input.withExport, false);
  const withImport = parseBooleanOption(input.withImport, false);
  const withAgentTools = parseBooleanOption(input.withAgentTools, false);
  const uniqueFields = fields.filter((f) => f.unique);
  const sortableBusinessFields = fields.filter((f) => f.sortable);

  const sortableFieldNames = [
    ...sortableBusinessFields.map((f) => f.name),
    ...(hasCreatedAt ? ["createdAt"] : []),
    ...(hasUpdatedAt ? ["updatedAt"] : []),
    "id",
  ];
  const defaultSortBy = hasUpdatedAt ? "updatedAt" : hasCreatedAt ? "createdAt" : "id";

  const useSystemPrefix = group === "system" || group === "log" || group === "monitor";
  const tablePrefix = useSystemPrefix ? "sys" : toCamelCase(group);
  const tableSnakePrefix = useSystemPrefix ? "sys" : toSnakeCase(group);

  const tableExport = parsedTable ? parsedTable.exportName : `${tablePrefix}${naming.pascalPlural}`;
  const tableName = parsedTable
    ? parsedTable.tableName
    : `${tableSnakePrefix}_${naming.snakePlural}`;

  return {
    ...naming,
    schemaSource,
    enableDataScope,
    labels,
    fieldLabels,
    group,
    groupLabels,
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
    departmentFields,
    dictFields,
    translatableFields,
    hasDeptField: departmentFields.length > 0,
    hasDictField: dictFields.length > 0,
    hasDeptFilterField: filterableFields.some((f) => f.kind === "dept"),
    hasDictFilterField: filterableFields.some((f) => f.kind === "dict"),
    hasTranslations: translatableFields.length > 0,
    hasAttachments: attachmentFields.length > 0,
    attachmentFields,
    withExport,
    withImport,
    withAgentTools,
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
    singleRecordOnly: uniqueFields.some(
      (field) => field.kind === "enum" && field.required && field.enumValues.length === 1,
    ),
    sortableBusinessFields,
    sortableFieldNames,
    defaultSortBy,
    hasBooleanField: fields.some((f) => f.kind === "boolean"),
    hasRequiredBooleanField: fields.some((f) => f.kind === "boolean" && f.required),
    hasIntegerField: fields.some((f) => f.pgType === "integer"),
    hasIntegerLikeField: fields.some((f) => f.kind === "number" && f.isInteger),
    hasNumericField: fields.some((f) => f.pgType === "numeric"),
    hasRealField: fields.some((f) => f.pgType === "real"),
    hasDoublePrecisionField: fields.some((f) => f.pgType === "doublePrecision"),
    hasNumberField: fields.some((f) => f.kind === "number"),
    hasStringField: fields.some((f) => f.kind === "string"),
    hasTextField: fields.some((f) => f.kind === "text"),
    ...(() => {
      const existingGroup = findExistingGroupModule(
        repoRoot,
        group,
        groupUpper,
        naming.kebabPlural,
      );
      return {
        existingGroupModule: existingGroup?.moduleExport ?? null,
        existingGroupFile: existingGroup?.fileStem ?? null,
      };
    })(),
    needsFormValidation:
      enableDataScope ||
      departmentFields.some((f) => f.required) ||
      dictFields.length > 0 ||
      fields.some(
        ({ kind, required }) =>
          kind === "string" ||
          kind === "text" ||
          (required && (kind === "number" || kind === "datetime")),
      ),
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
      templateFile: resolve(templateDir, "shared-permission-module.ts.hbs"),
      outputPath: resolve(targetRoot, `packages/shared/src/permissions/${context.kebabPlural}.ts`),
    },
    {
      templateFile: resolve(templateDir, "api-schema.ts.hbs"),
      outputPath: resolve(targetRoot, `apps/api/src/modules/${context.kebabPlural}/schema.ts`),
    },
    {
      templateFile: resolve(templateDir, "api-schema.test.ts.hbs"),
      outputPath: resolve(
        targetRoot,
        `apps/api/tests/unit/modules/${context.kebabPlural}.schema.test.ts`,
      ),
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

  const apiDir = `apps/api/src/modules/${context.kebabPlural}`;
  function add(template: string, output: string) {
    files.push({
      templateFile: resolve(templateDir, template + ".hbs"),
      outputPath: resolve(targetRoot, output),
    });
  }
  add(
    "admin-page.agent.test.tsx",
    `apps/admin/tests/components/${context.group}/${context.kebabPlural}.agent.test.tsx`,
  );
  if (context.hasAttachments || context.withExport || context.withImport)
    add("api-messages.ts", `${apiDir}/messages.ts`);
  if (context.hasAttachments) {
    add("shared-attachments.ts", `packages/shared/src/schemas/${context.kebabPlural}.ts`);
    add("api-attachments.ts", `${apiDir}/attachments.ts`);
  }
  if (context.withExport) {
    add("shared-export.ts", `packages/shared/src/exports/${context.kebabPlural}.ts`);
    add("api-export.ts", `${apiDir}/export.ts`);
  }
  if (context.withImport) {
    add("api-import.ts", `${apiDir}/import.ts`);
    add(
      "admin-import-dialog.tsx",
      `apps/admin/src/components/${context.group}/${context.kebabSingular}-import-dialog.tsx`,
    );
  }
  if (context.withAgentTools) {
    add("api-agent-tools.ts", `${apiDir}/agent-tools.ts`);
    add(
      "api-agent-tools.test.ts",
      `apps/api/tests/unit/modules/${context.kebabPlural}.agent-tools.test.ts`,
    );
  }

  for (const locale of SUPPORTED_LOCALES) {
    files.push({
      locale,
      templateFile: resolve(templateDir, "admin-messages.ts.hbs"),
      outputPath: resolve(
        targetRoot,
        `apps/admin/src/i18n/messages/${locale}/${context.kebabPlural}.ts`,
      ),
    });
  }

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
      execFileSync("pnpm", ["--filter", "@tenson/admin", "generate-routes"], {
        cwd: targetRoot,
        stdio: "pipe",
      });
    }
  },
};

function planWiredFile(absPath: string, transform: (source: string) => string) {
  if (!existsSync(absPath)) {
    throw new Error(`Expected integration file does not exist: ${absPath}`);
  }
  const current = readFileSync(absPath, "utf8");
  const next = transform(current);
  return next !== current ? { path: absPath, content: next } : null;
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
  const moduleMessages = (locale: Locale) => ({
    ...buildModuleMessages(locale, context.labels, context.fieldLabels, context.fields),
    ...(context.withExport
      ? {
          exportFailed: {
            "zh-CN": "导出失败",
            "en-US": "Export failed",
            "ja-JP": "エクスポートに失敗しました",
          }[locale],
          selectRow: {
            "zh-CN": "选择记录 {id}",
            "en-US": "Select record {id}",
            "ja-JP": "レコード {id} を選択",
          }[locale],
        }
      : {}),
    ...(context.withImport
      ? {
          import: { "zh-CN": "导入", "en-US": "Import", "ja-JP": "インポート" }[locale],
          importHelp: {
            "zh-CN": "使用模板批量新增记录。",
            "en-US": "Use the template to create records in bulk.",
            "ja-JP": "テンプレートを使ってレコードを一括追加します。",
          }[locale],
          importTemplate: {
            "zh-CN": "导入模板.xlsx",
            "en-US": "Import template.xlsx",
            "ja-JP": "インポート用テンプレート.xlsx",
          }[locale],
        }
      : {}),
    ...(context.hasAttachments
      ? {
          attachments: Object.fromEntries(
            context.attachmentFields.map((field) => [
              field,
              context.fieldLabels.get(field)![locale],
            ]),
          ),
          viewAttachments: {
            "zh-CN": "查看附件",
            "en-US": "View attachments",
            "ja-JP": "添付ファイルを表示",
          }[locale],
        }
      : {}),
  });
  const templateData = {
    ...context,
    firstField: context.fields[0]?.name,
    fieldNames: context.fields.map(({ name }) => name),
    // An empty first enum member must be submitted explicitly. A required
    // boolean still defaults to false.
    createDefaults: context.fields.filter(
      (field) =>
        field.required &&
        (field.kind === "boolean" || (field.kind === "enum" && !!field.defaultValue)),
    ),
    booleanFilters: context.filterableFields.filter((field) => field.kind === "boolean"),
    excelActions: [
      ...(context.withExport ? [{ suffix: "EXPORT", code: "export", order: 40 }] : []),
      ...(context.withImport ? [{ suffix: "IMPORT", code: "import", order: 50 }] : []),
    ],
    apiMessages: JSON.stringify(
      Object.fromEntries(
        SUPPORTED_LOCALES.map((locale) => [
          locale,
          {
            ...moduleMessages(locale),
            entityName: context.labels[locale],
            ...{
              "zh-CN": {
                template: "导入模板",
                report: "导入错误报告",
                invalidValue: "填写的值无效。",
                repeated: "与第 {row} 行重复。",
                required: "必填",
                optional: "选填",
              },
              "en-US": {
                template: "Import template",
                report: "Import errors",
                invalidValue: "Invalid value.",
                repeated: "Duplicate of row {row}.",
                required: "Required",
                optional: "Optional",
              },
              "ja-JP": {
                template: "インポート用テンプレート",
                report: "インポートエラー",
                invalidValue: "無効な値です。",
                repeated: "{row} 行目と重複しています。",
                required: "必須",
                optional: "任意",
              },
            }[locale],
          },
        ]),
      ),
      null,
      2,
    ),
  };

  const generated = files.map(({ locale, templateFile, outputPath }) => {
    const template = handlebars.compile(readFileSync(templateFile, "utf8"));
    const data = locale
      ? {
          ...templateData,
          messages: JSON.stringify(moduleMessages(locale), null, 2),
        }
      : templateData;
    return { path: outputPath, content: template(data) };
  });

  const wired: Array<{ path: string; content: string }> = [];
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
        resolve(targetRoot, "packages/shared/src/permissions/index.ts"),
        (src) => wirePermissionRegistryIndex(src, context),
      ],
      [
        resolve(targetRoot, "apps/api/src/app-routes.ts"),
        (src) => wireApiRouteRegistry(src, context),
      ],
      [
        resolve(targetRoot, "apps/admin/src/lib/layout/menu.ts"),
        (src) => wireAdminMenuFile(src, context),
      ],
      [
        resolve(targetRoot, "apps/admin/src/lib/api/query-keys.ts"),
        (src) => wireAdminQueryKeysFile(src, context),
      ],
    ];

    function wire(path: string, transform: (source: string, ctx: ModuleContext) => string) {
      wiringSteps.push([resolve(targetRoot, path), (source) => transform(source, context)]);
    }
    if (context.withExport) wire("packages/shared/src/exports/index.ts", wireExportIndex);
    if (context.withExport || context.withImport)
      wire("apps/api/src/lib/runtime/excel-modules.ts", wireExcelModules);
    if (context.hasAttachments) {
      wire("packages/shared/src/schemas/index.ts", wireSharedSchema);
      wire("apps/api/src/lib/runtime/attachments.ts", wireAttachmentRegistration);
    }
    if (context.hasTranslations)
      wire("apps/api/src/modules/translations/registry.ts", wireTranslationRegistry);
    if (context.withAgentTools)
      wire("apps/api/src/modules/agent/tools/custom-tools.ts", wireAgentTools);

    for (const locale of SUPPORTED_LOCALES) {
      if (context.withExport)
        wire(`apps/admin/src/i18n/messages/${locale}/exports.ts`, (source) =>
          wireExportMessages(source, context, locale),
        );
      const adminMessagesDir = `apps/admin/src/i18n/messages/${locale}`;
      wiringSteps.push(
        [
          resolve(targetRoot, adminMessagesDir, "index.ts"),
          (src) => wireAdminMessagesIndex(src, context),
        ],
        [
          resolve(targetRoot, adminMessagesDir, "shell.ts"),
          (src) => wireAdminSearchMessages(src, context),
        ],
        [
          resolve(targetRoot, `packages/shared/src/i18n/messages/${locale}.ts`),
          (src) => wireSharedMessages(src, context, locale),
        ],
      );
    }

    // Validate the full wiring against the current repository before inserting Permission codes.
    for (const [absPath, transform] of wiringSteps) {
      const next = planWiredFile(absPath, transform);
      if (next) wired.push(next);
    }
  }

  for (const file of [...generated, ...wired]) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.content, "utf8");
  }

  const generatedFiles = generated.map((file) => file.path);
  const wiredFiles = wired.map((file) => file.path);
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
