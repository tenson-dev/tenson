import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import ts from "typescript";

import type { FieldDescriptor, FieldKind } from "./field-parser";
import { toPascalCase, toUpperSnakeCase } from "./naming";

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

const SYSTEM_COLUMN_NAMES = new Set(["id", "deptId", "createdBy", "createdAt", "updatedAt"]);
const TEXTAREA_HINT_NAMES = new Set(["remark", "description", "summary", "note", "reason", "bio"]);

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
  ["numeric", "integer"],
  ["real", "integer"],
  ["doublePrecision", "integer"],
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

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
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

  if (localPgEnums.has(rootName)) {
    drizzleFn = "text";
    enumValues = localPgEnums.get(rootName) ?? [];
  } else {
    const optionsArg = rootCall.arguments[1];
    if (optionsArg && ts.isObjectLiteralExpression(unwrapExpression(optionsArg))) {
      const obj = unwrapExpression(optionsArg) as ts.ObjectLiteralExpression;
      for (const prop of obj.properties) {
        if (
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === "enum"
        ) {
          enumValues = extractEnumValues(prop.initializer, localPgEnums, checker);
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
  } else if (enumValues.length > 0) {
    kind = "enum";
  } else if (pgKind === "boolean") {
    kind = "boolean";
  } else if (pgKind === "integer" || pgKind === "bigint") {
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

  // Actor audit FKs such as updatedBy are populated server-side, not by form input.
  if (col.references?.tableExport === "user" && col.propertyName === "updatedBy") {
    return null;
  }

  const kind: FieldKind = col.kind;
  const pgType: FieldDescriptor["pgType"] =
    col.drizzleFn === "bigint"
      ? "bigint"
      : col.drizzleFn === "integer" || col.drizzleFn === "smallint" || col.drizzleFn === "serial"
        ? "integer"
        : col.drizzleFn === "boolean"
          ? "boolean"
          : col.drizzleFn === "timestamp" || col.drizzleFn === "date"
            ? "timestamp"
            : "text";

  return {
    name: col.propertyName,
    pascalName: toPascalCase(col.propertyName),
    upperSnakeName: toUpperSnakeCase(col.propertyName),
    columnName: col.sqlName,
    label: col.propertyName,
    kind,
    pgType,
    required: !col.nullable,
    unique: col.isUnique,
    enumValues: col.enumValues,
    defaultValue:
      kind === "boolean"
        ? false
        : kind === "enum" && col.enumValues[0] !== undefined
          ? col.enumValues[0]
          : undefined,
    searchable: kind === "string",
    filterable: kind === "enum" || kind === "boolean",
    sortable: kind === "string" || kind === "number" || kind === "datetime",
  };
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
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true);
  return parseDrizzleSchemaAst(sourceFile, filePath, checker);
}

export function parseDrizzleSchemaFile(filePath: string): ParsedTableInfo[] {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new Error(`Drizzle schema file not found: ${absPath}`);
  }
  const program = createProgramForFile(absPath);
  const programSource = program?.getSourceFile(absPath);
  if (program && programSource) {
    return parseDrizzleSchemaAst(programSource, absPath, program.getTypeChecker());
  }
  const sourceText = readFileSync(absPath, "utf8");
  return parseDrizzleSchemaSource(sourceText, absPath, null);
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
