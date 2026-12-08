export interface ModuleNaming {
  readonly rawName: string;
  readonly kebabSingular: string;
  readonly kebabPlural: string;
  readonly camelSingular: string;
  readonly camelPlural: string;
  readonly pascalSingular: string;
  readonly pascalPlural: string;
  readonly snakeSingular: string;
  readonly snakePlural: string;
  readonly upperSnakeSingular: string;
  readonly upperSnakePlural: string;
}

const INVARIANT_SINGULAR_SUFFIXES = ["ss", "us", "is"] as const;

export function splitIdentifierWords(raw: string): string[] {
  const normalized = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim();

  if (!normalized) {
    throw new Error(`Invalid identifier: "${raw}"`);
  }

  return normalized.split(/\s+/).map((word) => word.toLowerCase());
}

export function toCamelCase(raw: string): string {
  const words = splitIdentifierWords(raw);
  return words
    .map((word, index) => (index === 0 ? word : `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`))
    .join("");
}

export function toPascalCase(raw: string): string {
  const words = splitIdentifierWords(raw);
  return words.map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join("");
}

export function toKebabCase(raw: string): string {
  return splitIdentifierWords(raw).join("-");
}

export function toSnakeCase(raw: string): string {
  return splitIdentifierWords(raw).join("_");
}

export function toUpperSnakeCase(raw: string): string {
  return splitIdentifierWords(raw)
    .map((word) => word.toUpperCase())
    .join("_");
}

export function singularizeWord(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length <= 3) return lower;
  if (INVARIANT_SINGULAR_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
    return lower;
  }
  if (lower.endsWith("ies") && lower.length > 4) {
    return `${lower.slice(0, -3)}y`;
  }
  if (lower.endsWith("uses") && lower.length > 5) {
    return lower.slice(0, -2);
  }
  if (
    lower.endsWith("sses") ||
    lower.endsWith("xes") ||
    lower.endsWith("zes") ||
    lower.endsWith("ches") ||
    lower.endsWith("shes")
  ) {
    return lower.slice(0, -2);
  }
  if (lower.endsWith("s")) {
    return lower.slice(0, -1);
  }
  return lower;
}

export function pluralizeWord(word: string): string {
  const lower = word.toLowerCase();
  if (
    lower.endsWith("ies") ||
    lower.endsWith("ses") ||
    lower.endsWith("xes") ||
    lower.endsWith("zes") ||
    lower.endsWith("ches") ||
    lower.endsWith("shes")
  ) {
    return lower;
  }
  if (
    lower.endsWith("s") &&
    !INVARIANT_SINGULAR_SUFFIXES.some((suffix) => lower.endsWith(suffix))
  ) {
    return lower;
  }
  if (lower.endsWith("y") && lower.length > 1 && !/[aeiou]y$/.test(lower)) {
    return `${lower.slice(0, -1)}ies`;
  }
  if (
    lower.endsWith("s") ||
    lower.endsWith("x") ||
    lower.endsWith("z") ||
    lower.endsWith("ch") ||
    lower.endsWith("sh")
  ) {
    return `${lower}es`;
  }
  return `${lower}s`;
}

export function buildModuleNaming(rawName: string): ModuleNaming {
  const words = splitIdentifierWords(rawName);
  const lastWord = words[words.length - 1];
  if (!lastWord) {
    throw new Error(`Invalid module name: "${rawName}"`);
  }

  const singularLast = singularizeWord(lastWord);
  const pluralLast = pluralizeWord(singularLast);

  const singularWords = [...words.slice(0, -1), singularLast];
  const pluralWords = [...words.slice(0, -1), pluralLast];

  const joinCamel = (parts: string[]) =>
    parts
      .map((part, idx) => (idx === 0 ? part : `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`))
      .join("");
  const joinPascal = (parts: string[]) =>
    parts.map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`).join("");

  return {
    rawName,
    kebabSingular: singularWords.join("-"),
    kebabPlural: pluralWords.join("-"),
    camelSingular: joinCamel(singularWords),
    camelPlural: joinCamel(pluralWords),
    pascalSingular: joinPascal(singularWords),
    pascalPlural: joinPascal(pluralWords),
    snakeSingular: singularWords.join("_"),
    snakePlural: pluralWords.join("_"),
    upperSnakeSingular: singularWords.map((w) => w.toUpperCase()).join("_"),
    upperSnakePlural: pluralWords.map((w) => w.toUpperCase()).join("_"),
  };
}
