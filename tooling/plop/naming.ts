export type ModuleNaming = ReturnType<typeof buildModuleNaming>;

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

function capitalize(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function joinCamel(words: readonly string[]) {
  return words.map((word, index) => (index === 0 ? word : capitalize(word))).join("");
}

export function toCamelCase(raw: string): string {
  return joinCamel(splitIdentifierWords(raw));
}

export function toPascalCase(raw: string): string {
  return capitalize(toCamelCase(raw));
}

export function toKebabCase(raw: string): string {
  return splitIdentifierWords(raw).join("-");
}

export function toSnakeCase(raw: string): string {
  return splitIdentifierWords(raw).join("_");
}

export function toUpperSnakeCase(raw: string): string {
  return toSnakeCase(raw).toUpperCase();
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

export function buildModuleNaming(rawName: string) {
  const words = splitIdentifierWords(rawName);
  const lastWord = words[words.length - 1];
  if (!lastWord) {
    throw new Error(`Invalid module name: "${rawName}"`);
  }

  const singularLast = singularizeWord(lastWord);
  const pluralLast = pluralizeWord(singularLast);

  const singularWords = [...words.slice(0, -1), singularLast];
  const pluralWords = [...words.slice(0, -1), pluralLast];

  const camelSingular = joinCamel(singularWords);
  const camelPlural = joinCamel(pluralWords);
  const snakeSingular = singularWords.join("_");
  const snakePlural = pluralWords.join("_");

  return {
    rawName,
    kebabSingular: singularWords.join("-"),
    kebabPlural: pluralWords.join("-"),
    camelSingular,
    camelPlural,
    pascalSingular: capitalize(camelSingular),
    pascalPlural: capitalize(camelPlural),
    snakeSingular,
    snakePlural,
    upperSnakeSingular: snakeSingular.toUpperCase(),
    upperSnakePlural: snakePlural.toUpperCase(),
  } as const;
}
