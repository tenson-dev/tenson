import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import ts from "typescript";

import {
  buildFieldDescriptor,
  type FieldDescriptor,
  type FieldKind,
  SYSTEM_COLUMN_NAMES,
} from "./field-parser";
import { parseTsSource, unwrapExpression } from "./typescript-ast";

export interface ParsedColumnReference {
  readonly tableExport: string;
  readonly columnName: string;
}

export interface ParsedColumnInfo {
  readonly propertyName: string;
  readonly sqlName: string;
  readonly drizzleFn: string;
  readonly kind: FieldKind | "json" | "id" | "system";
  readonly nullable: boolean;
  readonly hasDefault: boolean;
  readonly isPrimaryKey: boolean;
  readonly isUnique: boolean;
  readonly enumValues: readonly string[];
  readonly references?: ParsedColumnReference;
}

export interface ParsedTableInfo {
  readonly exportName: string;
  readonly tableName: string;
  readonly filePath: string;
  readonly columns: readonly ParsedColumnInfo[];
  readonly hasDeptId: boolean;
  readonly hasCreatedBy: boolean;
  readonly hasCreatedAt: boolean;
  readonly hasUpdatedAt: boolean;
  readonly enableDataScope: boolean;
  readonly idColumn: ParsedColumnInfo | null;
  readonly businessFields: readonly FieldDescriptor[];
}

const TEXTAREA_HINT_NAMES = new Set(["remark", "description", "summary", "note", "reason", "bio"]);
const parsedSchemaFileCache = new Map<
  string,
  { readonly mtimeMs: number; readonly tables: readonly ParsedTableInfo[] }
>();

const DRIZZLE_PG_CORE_TYPES = new Map<string, FieldDescriptor["pgType"] | "json" | "ltree">([
  ["text", "text"],
  ["varchar", "text"],
  ["char", "text"],
  ["uuid", "text"],
  ["integer", "integer"],
  ["smallint", "integer"],
  ["serial", "integer"],
  ["bigint", "bigint"],
  ["bigserial", "bigint"],
  ["numeric", "numeric"],
  ["decimal", "numeric"],
  ["real", "real"],
  ["doublePrecision", "doublePrecision"],
  ["boolean", "boolean"],
  ["timestamp", "timestamp"],
  ["date", "timestamp"],
  ["jsonb", "json"],
  ["json", "json"],
  ["ltree", "ltree"],
]);

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return Boolean(modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword));
}

function extractStringLiteral(node: ts.Expression | undefined): string | null {
  if (!node) return null;
  const unwrapped = unwrapExpression(node);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

function extractStringArrayFromAst(node: ts.Expression): string[] {
  const unwrapped = unwrapExpression(node);
  if (!ts.isArrayLiteralExpression(unwrapped)) {
    return [];
  }
  const values: string[] = [];
  for (const elem of unwrapped.elements) {
    if (ts.isExpression(elem)) {
      const lit = extractStringLiteral(elem);
      if (lit !== null) {
        values.push(lit);
      }
    }
  }
  return values;
}

function extractStringValuesFromType(type: ts.Type, checker: ts.TypeChecker): string[] {
  if (type.isStringLiteral()) {
    return [type.value];
  }
  if (checker.isTupleType(type)) {
    const typeArgs = checker.getTypeArguments(type as ts.TypeReference);
    const values: string[] = [];
    for (const arg of typeArgs) {
      if (arg.isStringLiteral()) {
        values.push(arg.value);
      }
    }
    return values;
  }
  if (type.isUnion()) {
    const values: string[] = [];
    for (const member of type.types) {
      if (member.isStringLiteral()) {
        values.push(member.value);
      }
    }
    return values;
  }
  const indexType = type.getNumberIndexType();
  if (indexType) {
    return extractStringValuesFromType(indexType, checker);
  }
  return [];
}

function extractEnumValues(
  expr: ts.Expression,
  localPgEnums: Map<string, string[]>,
  checker: ts.TypeChecker | null,
): string[] {
  const astValues = extractStringArrayFromAst(expr);
  if (astValues.length > 0) {
    return astValues;
  }

  const unwrapped = unwrapExpression(expr);
  if (ts.isIdentifier(unwrapped)) {
    const localEnum = localPgEnums.get(unwrapped.text);
    if (localEnum && localEnum.length > 0) {
      return localEnum;
    }
  }

  if (checker) {
    const resolvedType = checker.getTypeAtLocation(unwrapped);
    const typeValues = extractStringValuesFromType(resolvedType, checker);
    if (typeValues.length > 0) {
      return Array.from(new Set(typeValues));
    }
  }

  return [];
}

function parseReferenceTarget(arg: ts.Expression | undefined): ParsedColumnReference | undefined {
  if (!arg) return undefined;
  const unwrapped = unwrapExpression(arg);
  if (!ts.isArrowFunction(unwrapped)) return undefined;
  let bodyExpr: ts.Expression | undefined;
  if (ts.isBlock(unwrapped.body)) {
    const ret = unwrapped.body.statements.find(ts.isReturnStatement);
    bodyExpr = ret?.expression;
  } else {
    bodyExpr = unwrapped.body;
  }
  if (!bodyExpr) return undefined;
  const target = unwrapExpression(bodyExpr);
  if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)) {
    return {
      tableExport: target.expression.text,
      columnName: target.name.text,
    };
  }
  return undefined;
}

function createProgramForFile(filePath: string): ts.Program | null {
  try {
    const dir = dirname(filePath);
    const configPath = ts.findConfigFile(dir, (p) => ts.sys.fileExists(p), "tsconfig.json");
    let options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
    };

    if (configPath) {
      const configFile = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
      if (!configFile.error) {
        const parsed = ts.parseJsonConfigFileContent(
          configFile.config,
          ts.sys,
          dirname(configPath),
        );
        options = { ...parsed.options, noEmit: true };
      }
    }

    return ts.createProgram([filePath], options);
  } catch {
    return null;
  }
}

function parseColumnDefinition(
  propertyName: string,
  initializer: ts.Expression,
  localPgEnums: Map<string, string[]>,
  checker: ts.TypeChecker | null,
): ParsedColumnInfo | null {
  const calls: ts.CallExpression[] = [];
  let cursor: ts.Expression = unwrapExpression(initializer);

  while (ts.isCallExpression(cursor)) {
    calls.unshift(cursor);
    if (ts.isPropertyAccessExpression(cursor.expression)) {
      cursor = unwrapExpression(cursor.expression.expression);
    } else {
      break;
    }
  }

  const rootCall = calls[0];
  if (!rootCall) return null;

  const rootName = ts.isIdentifier(rootCall.expression)
    ? rootCall.expression.text
    : ts.isPropertyAccessExpression(rootCall.expression)
      ? rootCall.expression.name.text
      : null;

  if (!rootName) return null;

  const sqlName = extractStringLiteral(rootCall.arguments[0]) ?? propertyName;
  let drizzleFn = rootName;
  let enumValues: string[] = [];
  let columnMode: string | undefined;

  if (localPgEnums.has(rootName)) {
    drizzleFn = "text";
    enumValues = localPgEnums.get(rootName) ?? [];
  } else {
    const optionsArg =
      extractStringLiteral(rootCall.arguments[0]) !== null
        ? rootCall.arguments[1]
        : rootCall.arguments[0];
    const options = optionsArg && unwrapExpression(optionsArg);
    if (options && ts.isObjectLiteralExpression(options)) {
      for (const prop of options.properties) {
        if (!ts.isPropertyAssignment(prop) || !ts.isIdentifier(prop.name)) continue;
        if (prop.name.text === "enum") {
          enumValues = extractEnumValues(prop.initializer, localPgEnums, checker);
        } else if (prop.name.text === "mode") {
          columnMode = extractStringLiteral(prop.initializer) ?? undefined;
        }
      }
    }
  }

  let isPrimaryKey = false;
  let isNotNull = false;
  let isUnique = false;
  let hasDefault = false;
  let references: ParsedColumnReference | undefined;

  for (const call of calls.slice(1)) {
    if (!ts.isPropertyAccessExpression(call.expression)) continue;
    const method = call.expression.name.text;
    if (method === "primaryKey") {
      isPrimaryKey = true;
      isNotNull = true;
    } else if (method === "notNull") {
      isNotNull = true;
    } else if (method === "unique") {
      isUnique = true;
    } else if (
      method === "default" ||
      method === "defaultNow" ||
      method === "generatedAlwaysAsIdentity" ||
      method === "$defaultFn"
    ) {
      hasDefault = true;
    } else if (method === "references") {
      references = parseReferenceTarget(call.arguments[0]);
    }
  }

  const nullable = !isNotNull && !isPrimaryKey;
  const pgKind = DRIZZLE_PG_CORE_TYPES.get(drizzleFn);

  let kind: ParsedColumnInfo["kind"];
  if (isPrimaryKey) {
    kind = "id";
  } else if (SYSTEM_COLUMN_NAMES.has(propertyName)) {
    kind = "system";
  } else if (references?.tableExport === "sysDepartments" && references.columnName === "id") {
    kind = "dept";
  } else if (enumValues.length > 0) {
    kind = "enum";
  } else if (pgKind === "boolean") {
    kind = "boolean";
  } else if (
    pgKind === "integer" ||
    pgKind === "bigint" ||
    pgKind === "real" ||
    pgKind === "doublePrecision" ||
    (pgKind === "numeric" && columnMode === "number")
  ) {
    kind = "number";
  } else if (pgKind === "timestamp") {
    kind = "datetime";
  } else if (pgKind === "json" || pgKind === "ltree") {
    kind = "json";
  } else if (TEXTAREA_HINT_NAMES.has(propertyName)) {
    kind = "text";
  } else {
    kind = "string";
  }

  return {
    propertyName,
    sqlName,
    drizzleFn,
    kind,
    nullable,
    hasDefault,
    isPrimaryKey,
    isUnique,
    enumValues,
    references,
  };
}

function toFieldDescriptor(col: ParsedColumnInfo): FieldDescriptor | null {
  if (
    col.isPrimaryKey ||
    SYSTEM_COLUMN_NAMES.has(col.propertyName) ||
    col.kind === "json" ||
    col.kind === "id" ||
    col.kind === "system"
  ) {
    return null;
  }

  // The service records the authenticated User as the audit actor.
  if (col.references?.tableExport === "sysUsers" && col.propertyName === "updatedBy") {
    return null;
  }

  const kind: FieldKind = col.kind;
  const pgType: FieldDescriptor["pgType"] =
    col.drizzleFn === "bigint" || col.drizzleFn === "bigserial"
      ? "bigint"
      : col.drizzleFn === "integer" || col.drizzleFn === "smallint" || col.drizzleFn === "serial"
        ? "integer"
        : col.drizzleFn === "numeric" || col.drizzleFn === "decimal"
          ? "numeric"
          : col.drizzleFn === "real"
            ? "real"
            : col.drizzleFn === "doublePrecision"
              ? "doublePrecision"
              : col.drizzleFn === "boolean"
                ? "boolean"
                : col.drizzleFn === "timestamp" || col.drizzleFn === "date"
                  ? "timestamp"
                  : "text";

  return buildFieldDescriptor({
    name: col.propertyName,
    columnName: col.sqlName,
    label: col.propertyName,
    kind,
    pgType,
    required: !col.nullable,
    unique: col.isUnique,
    searchable: kind === "string" && pgType === "text" && col.drizzleFn !== "uuid",
    enumValues: col.enumValues,
  });
}

export function parseDrizzleSchemaAst(
  sourceFile: ts.SourceFile,
  filePath = "schema.ts",
  checker: ts.TypeChecker | null = null,
): ParsedTableInfo[] {
  const localPgEnums = new Map<string, string[]>();

  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpression(decl.initializer);
      if (
        ts.isCallExpression(init) &&
        ts.isIdentifier(init.expression) &&
        init.expression.text === "pgEnum" &&
        init.arguments[1]
      ) {
        const enumValues = extractEnumValues(init.arguments[1], localPgEnums, checker);
        if (enumValues.length > 0) {
          localPgEnums.set(decl.name.text, enumValues);
        }
      }
    }
  }

  const tables: ParsedTableInfo[] = [];

  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt) || !hasExportModifier(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpression(decl.initializer);
      if (!ts.isCallExpression(init)) continue;
      if (!ts.isIdentifier(init.expression) || init.expression.text !== "pgTable") continue;

      const tableName = extractStringLiteral(init.arguments[0]);
      const columnsArg = init.arguments[1];
      if (!tableName || !columnsArg) continue;

      const columnsObj = unwrapExpression(columnsArg);
      if (!ts.isObjectLiteralExpression(columnsObj)) continue;

      const columns: ParsedColumnInfo[] = [];
      for (const prop of columnsObj.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const propName = ts.isIdentifier(prop.name)
          ? prop.name.text
          : ts.isStringLiteral(prop.name)
            ? prop.name.text
            : null;
        if (!propName) continue;

        const parsedCol = parseColumnDefinition(propName, prop.initializer, localPgEnums, checker);
        if (parsedCol) {
          columns.push(parsedCol);
        }
      }

      const hasDeptId = columns.some((col) => col.propertyName === "deptId");
      const hasCreatedBy = columns.some((col) => col.propertyName === "createdBy");
      const hasCreatedAt = columns.some((col) => col.propertyName === "createdAt");
      const hasUpdatedAt = columns.some((col) => col.propertyName === "updatedAt");
      const idColumn = columns.find((col) => col.isPrimaryKey) ?? null;

      const businessFields = columns
        .map(toFieldDescriptor)
        .filter((field): field is FieldDescriptor => field !== null);

      tables.push({
        exportName: decl.name.text,
        tableName,
        filePath,
        columns,
        hasDeptId,
        hasCreatedBy,
        hasCreatedAt,
        hasUpdatedAt,
        enableDataScope: hasDeptId && hasCreatedBy,
        idColumn,
        businessFields,
      });
    }
  }

  return tables;
}

export function parseDrizzleSchemaSource(
  sourceText: string,
  filePath = "schema.ts",
  checker: ts.TypeChecker | null = null,
): ParsedTableInfo[] {
  const sourceFile = parseTsSource(sourceText, filePath);
  return parseDrizzleSchemaAst(sourceFile, filePath, checker);
}

export function parseDrizzleSchemaFile(filePath: string): ParsedTableInfo[] {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new Error(`Drizzle schema file not found: ${absPath}`);
  }
  const mtimeMs = statSync(absPath).mtimeMs;
  const cached = parsedSchemaFileCache.get(absPath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return [...cached.tables];
  }

  const program = createProgramForFile(absPath);
  const programSource = program?.getSourceFile(absPath);
  const tables =
    program && programSource
      ? parseDrizzleSchemaAst(programSource, absPath, program.getTypeChecker())
      : parseDrizzleSchemaSource(readFileSync(absPath, "utf8"), absPath, null);

  parsedSchemaFileCache.set(absPath, { mtimeMs, tables });
  return [...tables];
}

export function listSchemaFiles(repoRoot: string): string[] {
  const schemaDir = resolve(repoRoot, "packages/db/src/schema");
  if (!existsSync(schemaDir)) {
    return [];
  }
  return readdirSync(schemaDir)
    .filter((file) => file.endsWith(".ts") && file !== "index.ts" && !file.endsWith(".test.ts"))
    .sort()
    .map((file) => resolve(schemaDir, file));
}

export function resolveSchemaFilePath(repoRoot: string, rawFile: string): string {
  const candidates = [
    resolve(repoRoot, rawFile),
    resolve(repoRoot, "packages/db/src/schema", rawFile),
    resolve(repoRoot, "packages/db/src/schema", `${basename(rawFile, ".ts")}.ts`),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Unable to locate Drizzle schema file "${rawFile}"`);
}
