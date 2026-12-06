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
