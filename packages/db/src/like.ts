import { ilike, or } from "drizzle-orm";

/**
 * Escapes PostgreSQL `LIKE` / `ILIKE` special wildcard characters (`\`, `%`, `_`) so user search
 * input is matched literally instead of turning `%` or `_` into wildcards.
 */
export function escapeLikePattern(input: string): string {
  return input.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * Formats a trimmed keyword into a safe PostgreSQL contains `ILIKE` pattern (`%escaped%`).
 */
export function toContainsLikePattern(keyword: string): string {
  return `%${escapeLikePattern(keyword.trim())}%`;
}

type SearchColumn = Parameters<typeof ilike>[0];

export function matchesKeyword(
  keyword: string | undefined,
  ...columns: [SearchColumn, ...SearchColumn[]]
) {
  // 空关键词不应排除所有搜索列都为 NULL 的行。
  if (!keyword?.trim()) return undefined;
  const pattern = toContainsLikePattern(keyword);
  return or(...columns.map((column) => ilike(column, pattern)));
}
