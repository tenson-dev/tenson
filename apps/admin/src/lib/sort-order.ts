/**
 * Shared integer formatting and range clamping utilities for numeric form fields.
 */
export const INTEGER_NUMBER_FORMAT: Intl.NumberFormatOptions = {
  maximumFractionDigits: 0,
};

export const DEPARTMENT_SORT_ORDER_MAX = 99_999;
export const DICT_ITEM_SORT_ORDER_MAX = 999_999;

export function clampInteger(
  value: number | null | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampOptionalInteger(
  value: number | null | undefined,
  min: number,
  max: number,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Clamps and rounds a nullable numeric input value into a valid integer within `[0, max]`.
 */
export function normalizeSortOrder(value: number | null | undefined, max: number): number {
  return clampInteger(value, 0, max, 0);
}
