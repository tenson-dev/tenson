import { toCamelCase, toPascalCase, toSnakeCase, toUpperSnakeCase } from "./naming";

export type FieldKind =
  | "string"
  | "text"
  | "number"
  | "boolean"
  | "enum"
  | "datetime"
  | "dept"
  | "dict";

export type FieldPgType =
  | "text"
  | "integer"
  | "bigint"
  | "numeric"
  | "real"
  | "doublePrecision"
  | "boolean"
  | "timestamp";

export interface FieldDescriptor {
  readonly name: string;
  readonly pascalName: string;
  readonly upperSnakeName: string;
  readonly columnName: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly pgType: FieldPgType;
  readonly isInteger: boolean;
  readonly required: boolean;
  readonly unique: boolean;
  readonly enumValues: readonly string[];
  readonly defaultValue?: string | number | boolean;
  readonly searchable: boolean;
  readonly filterable: boolean;
  readonly sortable: boolean;
  readonly translatable: boolean;
  readonly dictCode?: string;
  readonly departmentName: string;
}

export const DEFAULT_FIELDS_DSL =
  "name:string:required,status:enum(active|disabled):required,remark:text";

/** Single source of truth for columns managed automatically by the module templates. */
export const SYSTEM_COLUMN_NAMES: ReadonlySet<string> = new Set([
  "id",
  "deptId",
  "createdBy",
  "createdAt",
  "updatedAt",
]);

export type FieldDescriptorInput = Pick<FieldDescriptor, "name" | "kind" | "pgType" | "required"> &
  Partial<
    Pick<
      FieldDescriptor,
      | "columnName"
      | "label"
      | "unique"
      | "enumValues"
      | "searchable"
      | "filterable"
      | "sortable"
      | "translatable"
      | "dictCode"
    >
  >;

/**
 * Normalizes a field specification (from either `--fields` DSL or Drizzle AST extraction)
 * into a canonical `FieldDescriptor` with consistent enum/boolean default semantics.
 */
export function buildFieldDescriptor(input: FieldDescriptorInput): FieldDescriptor {
  const enumValues = input.enumValues ?? [];
  return {
    name: input.name,
    pascalName: toPascalCase(input.name),
    upperSnakeName: toUpperSnakeCase(input.name),
    columnName: input.columnName ?? toSnakeCase(input.name),
    label: input.label ?? input.name,
    kind: input.kind,
    translatable: input.translatable ?? false,
    dictCode: input.dictCode,
    departmentName: input.name.replace(/Id$/, "") + "Name",
    pgType: input.pgType,
    isInteger: input.pgType === "integer" || input.pgType === "bigint",
    required: input.required,
    unique: input.unique ?? false,
    enumValues,
    defaultValue:
      input.kind === "boolean" && input.required
        ? false
        : input.kind === "enum" && input.required
          ? enumValues[0]
          : undefined,
    searchable:
      input.searchable ??
      (input.translatable === true || (input.kind === "string" && input.pgType === "text")),
    filterable:
      input.filterable ??
      (input.kind === "enum" || input.kind === "boolean" || input.kind === "dict"),
    sortable:
      input.sortable ??
      (input.translatable === true ||
        input.kind === "string" ||
        input.kind === "number" ||
        input.kind === "datetime"),
  };
}

const VALID_FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

// 枚举中的逗号分隔候选值，冒号可以是值的一部分。只有括号外的分隔符属于字段语法。
function splitOutsideParentheses(input: string, separator: "," | ":"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === separator && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function parseTypeSpec(
  rawType: string,
): Pick<FieldDescriptor, "kind" | "pgType" | "enumValues" | "dictCode"> {
  const trimmed = rawType.trim();
  const lower = trimmed.toLowerCase();

  if (lower === "string" || lower === "varchar") {
    return { kind: "string", pgType: "text", enumValues: [] };
  }
  if (lower === "text") {
    return { kind: "text", pgType: "text", enumValues: [] };
  }
  if (lower === "number" || lower === "int" || lower === "integer") {
    return { kind: "number", pgType: "integer", enumValues: [] };
  }
  if (lower === "bigint") {
    return { kind: "number", pgType: "bigint", enumValues: [] };
  }
  if (lower === "decimal" || lower === "numeric") {
    return { kind: "number", pgType: "numeric", enumValues: [] };
  }
  if (lower === "float" || lower === "real") {
    return { kind: "number", pgType: "real", enumValues: [] };
  }
  if (lower === "double" || lower === "doubleprecision") {
    return { kind: "number", pgType: "doublePrecision", enumValues: [] };
  }
  if (lower === "boolean" || lower === "bool") {
    return { kind: "boolean", pgType: "boolean", enumValues: [] };
  }
  if (lower === "datetime" || lower === "date" || lower === "timestamp") {
    return { kind: "datetime", pgType: "timestamp", enumValues: [] };
  }

  if (lower === "dept") return { kind: "dept", pgType: "bigint", enumValues: [] };
  const dictMatch = /^dict\(([a-zA-Z][a-zA-Z0-9_]*)\)$/i.exec(trimmed);
  if (dictMatch?.[1])
    return { kind: "dict", pgType: "text", enumValues: [], dictCode: dictMatch[1] };

  const enumMatch = /^enum\(([^)]+)\)$/i.exec(trimmed);
  if (enumMatch?.[1]) {
    const values = enumMatch[1]
      .split(/[|,]/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const uniqueValues = Array.from(new Set(values));
    if (uniqueValues.length === 0) {
      throw new Error(`Enum field type "${rawType}" must declare at least one value`);
    }
    return { kind: "enum", pgType: "text", enumValues: uniqueValues };
  }

  throw new Error(
    `Unsupported field type "${rawType}". Expected one of: string, text, number, bigint, decimal, numeric, float, real, double, boolean, datetime, dept, dict(code), enum(a|b).`,
  );
}

export function parseFieldsDsl(dsl: string | undefined): FieldDescriptor[] {
  const segments = splitOutsideParentheses(dsl?.trim() || DEFAULT_FIELDS_DSL, ",");
  if (segments.length === 0) {
    throw new Error("At least one field is required");
  }

  const seenNames = new Set<string>();
  return segments.map((segment) => {
    const [rawName, rawType, ...modifiers] = splitOutsideParentheses(segment, ":");

    if (!rawName || !rawType) {
      throw new Error(
        `Invalid field segment "${segment}". Expected "<name>:<type>[:required|:unique|:searchable|:filterable|:sortable]".`,
      );
    }

    if (!VALID_FIELD_NAME_PATTERN.test(rawName)) {
      throw new Error(`Invalid field name "${rawName}". Must start with a letter.`);
    }

    const name = toCamelCase(rawName);
    if (SYSTEM_COLUMN_NAMES.has(name)) {
      throw new Error(
        `Field "${name}" is managed automatically by the module template and cannot be declared manually.`,
      );
    }
    if (seenNames.has(name)) {
      throw new Error(`Duplicate field name "${name}".`);
    }
    seenNames.add(name);

    const fieldType = parseTypeSpec(rawType);
    let required = fieldType.kind === "boolean";
    let unique: boolean | undefined;
    let searchable: boolean | undefined;
    let filterable: boolean | undefined;
    let sortable: boolean | undefined;
    let label: string | undefined;
    let translatable = false;

    for (const modifier of modifiers) {
      const lowerMod = modifier.toLowerCase();
      if (lowerMod === "required" || lowerMod === "notnull") {
        required = true;
      } else if (lowerMod === "optional" || lowerMod === "nullable") {
        required = false;
      } else if (lowerMod === "unique") {
        unique = true;
      } else if (lowerMod === "searchable" || lowerMod === "search") {
        searchable = true;
      } else if (lowerMod === "filterable" || lowerMod === "filter") {
        filterable = true;
      } else if (lowerMod === "sortable" || lowerMod === "sort") {
        sortable = true;
      } else if (lowerMod === "translatable") {
        if (fieldType.kind !== "string" && fieldType.kind !== "text") {
          throw new Error(`Field "${name}" must be string or text to be translatable`);
        }
        translatable = true;
      } else if (lowerMod.startsWith("label=")) {
        const customLabel = modifier.slice("label=".length).trim();
        if (customLabel.length > 0) {
          label = customLabel;
        }
      } else {
        throw new Error(`Unknown field modifier "${modifier}" on field "${rawName}".`);
      }
    }

    return buildFieldDescriptor({
      name,
      ...fieldType,
      label,
      required,
      unique,
      searchable,
      filterable,
      sortable,
      translatable,
    });
  });
}
