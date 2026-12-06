/**
 * Shared integer formatting and submission-time normalization for `NumberInput`-backed sortOrder fields.
 */
export const INTEGER_NUMBER_FORMAT: Intl.NumberFormatOptions = {
  maximumFractionDigits: 0,
};

export const DEPARTMENT_SORT_ORDER_MAX = 99_999;
export const DICT_ITEM_SORT_ORDER_MAX = 999_999;

/**
 * Clamps and rounds a nullable numeric input value into a valid integer within `[0, max]`.
 */
export function normalizeSortOrder(value: number | null | undefined, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.min(max, Math.max(0, Math.round(value)));
}
