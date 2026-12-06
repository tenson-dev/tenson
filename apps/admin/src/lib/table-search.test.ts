import { describe, expect, it } from "vitest";

import {
  booleanStringFilter,
  buildSortingState,
  defineTableSearch,
  enumFilter,
  intRangeFilter,
  isoDateFilter,
  positiveIntFilter,
  stringFilter,
} from "./table-search";

describe("Schema-driven URL Search Params codec for DataTable views", () => {
  const usersSearch = defineTableSearch({
    sortBy: ["name", "username", "createdAt"] as const,
    filters: {
      keyword: stringFilter,
      deptId: positiveIntFilter,
      status: enumFilter(["active", "disabled"] as const),
    },
  });

  const auditSearch = defineTableSearch({
    sortBy: ["createdAt", "durationMs", "statusCode"] as const,
    filters: {
      keyword: stringFilter,
      action: stringFilter,
      impersonatedOnly: booleanStringFilter,
      statusCode: intRangeFilter(100, 599),
      startAt: isoDateFilter,
      endAt: isoDateFilter,
    },
  });

  it("parses declared fields with strict typing and strips foreign or invalid parameters", () => {
    expect(
      usersSearch.parse({
        page: "3",
        pageSize: "50",
        keyword: "  alice  ",
        deptId: "12",
        status: "active",
        sortBy: "createdAt",
        sortOrder: "asc",
        // Foreign parameter from another page must be dropped
        noticeType: "announcement",
        statusCode: "200",
      }),
    ).toEqual({
      page: 3,
      pageSize: 50,
      keyword: "alice",
      deptId: 12,
      status: "active",
      sortBy: "createdAt",
      sortOrder: "asc",
    });
  });

  it("falls back safely on invalid sortBy, enum, numeric, and ISO date values", () => {
    expect(
      usersSearch.parse({
        page: "-5",
        pageSize: "999",
        deptId: "abc",
        keyword: "   ",
        status: "deleted",
        sortBy: "nonexistentColumn",
        sortOrder: "invalid",
      }),
    ).toEqual({
      page: 1,
      pageSize: 100,
      sortOrder: "desc",
    });

    expect(
      auditSearch.parse({
        statusCode: "999",
        impersonatedOnly: "yes",
        startAt: "not-a-date",
        endAt: "2026-12-06T23:59:59.999Z",
      }),
    ).toEqual({
      page: 1,
      pageSize: 20,
      sortOrder: "desc",
      endAt: "2026-12-06T23:59:59.999Z",
    });

    // Empty/whitespace strings must NOT coerce to 0 when min <= 0
    const zeroBasedRange = intRangeFilter(0, 10);
    expect(zeroBasedRange.parse("")).toBeUndefined();
    expect(zeroBasedRange.parse("   ")).toBeUndefined();
    expect(zeroBasedRange.parse("0")).toBe(0);
  });

  it("validates ISO dates and numeric bounds symmetrically during serialize", () => {
    const serialized = auditSearch.serialize({
      page: 2,
      pageSize: 20,
      action: "  system:user:create ",
      impersonatedOnly: "true",
      statusCode: 201,
      startAt: "invalid-date-string",
      endAt: "2026-12-06T23:59:59.999Z",
      sortBy: "durationMs",
      sortOrder: "asc",
    });

    expect(serialized).toEqual({
      page: 2,
      action: "system:user:create",
      impersonatedOnly: "true",
      statusCode: 201,
      endAt: "2026-12-06T23:59:59.999Z",
      sortBy: "durationMs",
      sortOrder: "asc",
    });

    expect(auditSearch.parse(serialized)).toEqual({
      page: 2,
      pageSize: 20,
      action: "system:user:create",
      impersonatedOnly: "true",
      statusCode: 201,
      endAt: "2026-12-06T23:59:59.999Z",
      sortBy: "durationMs",
      sortOrder: "asc",
    });
  });

  it("bridges DataTable sorting and pagination updates back to serialized URL params", () => {
    expect(buildSortingState({ sortOrder: "desc" })).toEqual([]);
    expect(buildSortingState({ sortBy: "createdAt", sortOrder: "desc" })).toEqual([
      { id: "createdAt", desc: true },
    ]);
    expect(buildSortingState({ sortBy: "name", sortOrder: "asc" })).toEqual([
      { id: "name", desc: false },
    ]);

    const history: Array<Record<string, unknown>> = [];
    const controls = usersSearch.createControls(
      { page: 3, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      (next) => {
        history.push(next);
      },
    );

    expect(controls.sorting).toEqual([{ id: "name", desc: false }]);
    controls.onPaginationChange({ page: 4, pageSize: 50 });
    controls.onSortingChange((prev) => [{ id: prev[0]!.id, desc: !prev[0]!.desc }]);
    controls.onSortingChange([{ id: "invalidColumn", desc: true }]);
    controls.onSortingChange([]);

    expect(history).toEqual([
      { page: 4, pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { keyword: "alice", sortBy: "name", sortOrder: "desc" },
      { keyword: "alice" },
      { keyword: "alice" },
    ]);
  });
});
