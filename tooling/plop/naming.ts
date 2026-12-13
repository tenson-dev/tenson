import { camelCase, constantCase, kebabCase, pascalCase, snakeCase } from "change-case";
import pluralize from "pluralize";

export type ModuleNaming = ReturnType<typeof buildModuleNaming>;

// 标识符必须独立于运行脚手架的系统语言，数字片段直接并入驼峰名。
const options = { locale: false, mergeAmbiguousCharacters: true } as const;

function identifier(raw: string) {
  const value = raw.replace(/[^a-zA-Z0-9]+/g, " ").trim();
  if (!value) throw new Error(`Invalid identifier: "${raw}"`);
  return value;
}

export const toCamelCase = (raw: string) => camelCase(identifier(raw), options);
export const toPascalCase = (raw: string) => pascalCase(identifier(raw), options);
export const toKebabCase = (raw: string) => kebabCase(identifier(raw), options);
export const toSnakeCase = (raw: string) => snakeCase(identifier(raw), options);
export const toUpperSnakeCase = (raw: string) => constantCase(identifier(raw), options);

export function buildModuleNaming(rawName: string) {
  // Only the final noun changes number. The prefix is part of the resource name.
  const name = toKebabCase(rawName);
  const prefixEnd = name.lastIndexOf("-") + 1;
  const prefix = name.slice(0, prefixEnd);
  const noun = pluralize.singular(name.slice(prefixEnd));
  const kebabSingular = prefix + noun;
  const kebabPlural = prefix + pluralize.plural(noun);
  return {
    rawName,
    kebabSingular,
    kebabPlural,
    camelSingular: toCamelCase(kebabSingular),
    camelPlural: toCamelCase(kebabPlural),
    pascalSingular: toPascalCase(kebabSingular),
    pascalPlural: toPascalCase(kebabPlural),
    snakeSingular: toSnakeCase(kebabSingular),
    snakePlural: toSnakeCase(kebabPlural),
    upperSnakeSingular: toUpperSnakeCase(kebabSingular),
    upperSnakePlural: toUpperSnakeCase(kebabPlural),
  } as const;
}
