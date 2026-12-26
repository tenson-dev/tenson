import { DEPARTMENT_SORT_ORDER_MAX, DICT_ITEM_SORT_ORDER_MAX } from "@tenson/shared";
import { describe, expect, it } from "vitest";

import { clampInteger, clampOptionalInteger, normalizeSortOrder } from "@/lib/table/sort-order";

describe("normalizeSortOrder", () => {
  it("normalizes null, invalid, negative, fractional, and out-of-range values into valid integers", () => {
    expect(normalizeSortOrder(null, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(undefined, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(Number.NaN, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(Number.POSITIVE_INFINITY, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(-5, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(1.4, DEPARTMENT_SORT_ORDER_MAX)).toBe(1);
    expect(normalizeSortOrder(1.5, DEPARTMENT_SORT_ORDER_MAX)).toBe(2);
    expect(normalizeSortOrder(1_000_000, DEPARTMENT_SORT_ORDER_MAX)).toBe(99_999);
    expect(normalizeSortOrder(1_000_000, DICT_ITEM_SORT_ORDER_MAX)).toBe(999_999);
    expect(normalizeSortOrder(42, DEPARTMENT_SORT_ORDER_MAX)).toBe(42);
    expect(clampInteger(0, 1, 5, 3)).toBe(1);
    expect(clampInteger(null, 1, 5, 3)).toBe(3);
    expect(clampOptionalInteger(null, 1_000, 60_000)).toBeNull();
    expect(clampOptionalInteger(500, 1_000, 60_000)).toBe(1_000);
    expect(clampOptionalInteger(90_000, 1_000, 60_000)).toBe(60_000);
  });
});
