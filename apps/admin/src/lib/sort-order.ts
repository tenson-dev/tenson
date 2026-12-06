import { useCallback, useRef, useState } from "react";

/**
 * Shared integer formatting, range clamping, and synchronized ref state for `NumberInput` fields.
 * Base UI / `@ui-sdk/react` commits typed numeric edits synchronously on blur/Enter just before
 * form submission, so pairing React state with a ref ensures submit handlers always read the
 * freshest committed value.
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

/**
 * Synchronizes a controlled `NumberInput` value with a ref so form submission immediately after
 * typing + Enter reads the latest committed numeric value.
 */
export function useSyncedNumberInput(initialValue: number | null) {
  const [value, setValue] = useState<number | null>(initialValue);
  const latestRef = useRef<number | null>(initialValue);

  const onValueChange = useCallback((next: number | null) => {
    latestRef.current = next;
    setValue(next);
  }, []);

  return { value, latestRef, onValueChange };
}
