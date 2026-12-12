import { reconcileSearchDraft, type SearchDraftState } from "@workspace/ui/blocks/data-table";
import { describe, expect, it } from "vitest";

import {
  clampInteger,
  clampOptionalInteger,
  DEPARTMENT_SORT_ORDER_MAX,
  DICT_ITEM_SORT_ORDER_MAX,
  normalizeSortOrder,
} from "@/lib/sort-order";

describe("normalizeSortOrder", () => {
  it("normalizes null, invalid, negative, fractional, and out-of-range values into valid integers", () => {
    expect(normalizeSortOrder(null, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(undefined, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(Number.NaN, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(Number.POSITIVE_INFINITY, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(-5, DEPARTMENT_SORT_ORDER_MAX)).toBe(0);
    expect(normalizeSortOrder(1.4, DEPARTMENT_SORT_ORDER_MAX)).toBe(1);
    expect(normalizeSortOrder(1.5, DEPARTMENT_SORT_ORDER_MAX)).toBe(2);
    expect(normalizeSortOrder(1_000_000, DEPARTMENT_SORT_ORDER_MAX)).toBe(
      DEPARTMENT_SORT_ORDER_MAX,
    );
    expect(normalizeSortOrder(1_000_000, DICT_ITEM_SORT_ORDER_MAX)).toBe(DICT_ITEM_SORT_ORDER_MAX);
    expect(normalizeSortOrder(42, DEPARTMENT_SORT_ORDER_MAX)).toBe(42);
    expect(clampInteger(0, 1, 5, 3)).toBe(1);
    expect(clampInteger(null, 1, 5, 3)).toBe(3);
    expect(clampOptionalInteger(null, 1_000, 60_000)).toBeNull();
    expect(clampOptionalInteger(500, 1_000, 60_000)).toBe(1_000);
    expect(clampOptionalInteger(90_000, 1_000, 60_000)).toBe(60_000);
  });
});

describe("reconcileSearchDraft", () => {
  it("preserves newer keystrokes when a previously emitted value echoes back via externalValue", () => {
    // Initial externalValue="", debounce emitted "a", user already typed "ab" before URL echoed "a".
    const state: SearchDraftState = {
      base: "",
      value: "ab",
      emitted: "a",
      externalResets: 0,
    };

    const next = reconcileSearchDraft(state, "a");
    expect(next).toEqual({
      base: "a",
      value: "ab",
      emitted: null,
      externalResets: 0,
    });
  });

  it("resets draft and increments externalResets when externalValue changes unexpectedly", () => {
    const state: SearchDraftState = {
      base: "ab",
      value: "abc",
      emitted: null,
      externalResets: 0,
    };

    const next = reconcileSearchDraft(state, "");
    expect(next).toEqual({
      base: "",
      value: "",
      emitted: null,
      externalResets: 1,
    });
  });
});
