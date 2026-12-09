import { toCamelCase, toPascalCase, toSnakeCase, toUpperSnakeCase } from "./naming";

export type FieldKind = "string" | "text" | "number" | "boolean" | "enum" | "datetime";

export interface FieldDescriptor {
  readonly name: string;
  readonly pascalName: string;
  readonly upperSnakeName: string;
  readonly columnName: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly pgType: "text" | "integer" | "bigint" | "boolean" | "timestamp";
  readonly required: boolean;
  readonly unique: boolean;
  readonly enumValues: readonly string[];
  readonly defaultValue?: string | number | boolean;
  readonly searchable: boolean;
  readonly filterable: boolean;
  readonly sortable: boolean;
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

export interface FieldDescriptorInput {
  readonly name: string;
  readonly columnName?: string;
  readonly label?: string;
  readonly kind: FieldKind;
  readonly pgType: FieldDescriptor["pgType"];
  readonly required: boolean;
  readonly unique?: boolean;
  readonly enumValues?: readonly string[];
  readonly searchable?: boolean;
  readonly filterable?: boolean;
  readonly sortable?: boolean;
}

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
    pgType: input.pgType,
    required: input.required,
    unique: input.unique ?? false,
    enumValues,
    defaultValue:
      input.kind === "boolean"
        ? false
        : input.kind === "enum" && input.required
          ? enumValues[0]
          : undefined,
    searchable: input.searchable ?? input.kind === "string",
    filterable: input.filterable ?? (input.kind === "enum" || input.kind === "boolean"),
    sortable:
      input.sortable ??
      (input.kind === "string" || input.kind === "number" || input.kind === "datetime"),
  };
}

const VALID_FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;

  for (const ch of input) {
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === "," && depth === 0) {
      if (current.trim().length > 0) {
        parts.push(current.trim());
      }
      current = "";
    } else {
      current += ch;
    }
  }

  if (current.trim().length > 0) {
    parts.push(current.trim());
  }

  return parts;
}

function splitFieldTokens(segment: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let depth = 0;

  for (const ch of segment) {
    if (ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ":" && depth === 0) {
      tokens.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }

  tokens.push(current.trim());
  return tokens.filter((token) => token.length > 0);
}

function parseTypeSpec(rawType: string): {
  kind: FieldKind;
  pgType: FieldDescriptor["pgType"];
  enumValues: string[];
} {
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
  if (lower === "boolean" || lower === "bool") {
    return { kind: "boolean", pgType: "boolean", enumValues: [] };
  }
  if (lower === "datetime" || lower === "date" || lower === "timestamp") {
    return { kind: "datetime", pgType: "timestamp", enumValues: [] };
  }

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
    `Unsupported field type "${rawType}". Expected one of: string, text, number, bigint, boolean, datetime, enum(a|b).`,
  );
}

export function parseFieldsDsl(dsl: string | undefined): FieldDescriptor[] {
  const effectiveDsl = dsl && dsl.trim().length > 0 ? dsl.trim() : DEFAULT_FIELDS_DSL;
  const segments = splitTopLevelCommas(effectiveDsl);
  if (segments.length === 0) {
    throw new Error("At least one field is required");
  }

  const seenNames = new Set<string>();
  const fields: FieldDescriptor[] = [];

  for (const segment of segments) {
    const tokens = splitFieldTokens(segment);
    const rawName = tokens[0];
    const rawType = tokens[1];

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

    const { kind, pgType, enumValues } = parseTypeSpec(rawType);
    const modifiers = tokens.slice(2);

    let required = kind === "boolean";
    let unique = false;
    let searchable = kind === "string";
    let filterable = kind === "enum" || kind === "boolean";
    let sortable = kind === "string" || kind === "number" || kind === "datetime";
    let label = name;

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
      } else if (lowerMod.startsWith("label=")) {
        const customLabel = modifier.slice("label=".length).trim();
        if (customLabel.length > 0) {
          label = customLabel;
        }
      } else {
        throw new Error(`Unknown field modifier "${modifier}" on field "${rawName}".`);
      }
    }

    fields.push(
      buildFieldDescriptor({
        name,
        label,
        kind,
        pgType,
        required,
        unique,
        enumValues,
        searchable,
        filterable,
        sortable,
      }),
    );
  }

  return fields;
}
