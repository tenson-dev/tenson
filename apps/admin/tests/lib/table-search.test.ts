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
} from "@/lib/table/table-search";

describe("Schema-driven URL Search Params codec for DataTable views", () => {
  const usersSearch = defineTableSearch({
    sortBy: ["name", "username", "createdAt"] as const,
    columnFilters: ["status"],
    filters: {
      keyword: stringFilter,
      deptId: positiveIntFilter,
      status: enumFilter(["active", "disabled"] as const),
    },
  });

  const auditSearch = defineTableSearch({
    sortBy: ["createdAt", "durationMs", "statusCode"] as const,
    columnFilters: ["statusCode"],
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

    let current = usersSearch.validateSearch({
      page: 3,
      keyword: "alice",
      sortBy: "name",
      sortOrder: "asc",
    });
    const history: Array<typeof current> = [];
    const { tableState } = usersSearch.createControls(current, (update) => {
      current = update(current);
      history.push(current);
    });

    expect(tableState.sorting).toEqual([{ id: "name", desc: false }]);
    expect(tableState.pagination).toEqual({ pageIndex: 2, pageSize: 20 });
    tableState.onPaginationChange((previous) => ({
      ...previous,
      pageIndex: previous.pageIndex + 1,
    }));
    tableState.onPaginationChange({ pageIndex: 3, pageSize: 50 });
    tableState.onSortingChange((previous) =>
      previous.map((sort) => ({ ...sort, desc: !sort.desc })),
    );
    tableState.onSortingChange([{ id: "invalidColumn", desc: true }]);

    expect(history).toEqual([
      { page: 4, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "desc" },
      { pageSize: 50, keyword: "alice" },
    ]);
  });

  it("preserves a recent filter and a department scope when typing or clearing toolbar filters", () => {
    let current = usersSearch.validateSearch({
      page: 4,
      pageSize: 50,
      deptId: 12,
      status: "disabled",
      sortBy: "name",
      sortOrder: "desc",
    });
    const { tableState } = usersSearch.createControls(current, (update) => {
      current = update(current);
    });

    expect(tableState.globalFilter).toBe("");
    expect(tableState.columnFilters).toEqual([{ id: "status", value: "disabled" }]);
    tableState.onColumnFiltersChange([
      { id: "status", value: "active" },
      { id: "deptId", value: "13" },
    ]);
    tableState.onGlobalFilterChange("  alice  ");
    expect(current).toEqual({
      deptId: 12,
      keyword: "alice",
      pageSize: 50,
      sortBy: "name",
      sortOrder: "desc",
      status: "active",
    });

    tableState.onGlobalFilterChange("");
    tableState.onColumnFiltersChange([]);
    expect(current).toEqual({ deptId: 12, pageSize: 50, sortBy: "name", sortOrder: "desc" });
  });

  it("uses string facet values while keeping numeric status codes in the URL query", () => {
    let current = auditSearch.validateSearch({
      page: 3,
      statusCode: 200,
      impersonatedOnly: "true",
    });
    const { tableState } = auditSearch.createControls(current, (update) => {
      current = update(current);
    });

    expect(tableState.columnFilters).toEqual([{ id: "statusCode", value: "200" }]);
    tableState.onColumnFiltersChange([{ id: "statusCode", value: "403" }]);
    expect(current).toEqual({ statusCode: 403, impersonatedOnly: "true" });
    tableState.onColumnFiltersChange([{ id: "statusCode", value: "999" }]);
    expect(current).toEqual({ impersonatedOnly: "true" });
  });

  it("projects clean API query params via toQuery, omitting sortOrder when sortBy is unset and honoring defaultSortBy", () => {
    const plain = usersSearch.createControls({ page: 2, keyword: "bob" }, () => {});
    expect(plain.query).toEqual({
      page: 2,
      pageSize: 20,
      keyword: "bob",
    });

    const sorted = usersSearch.createControls({ sortBy: "name", sortOrder: "asc" }, () => {});
    expect(sorted.query).toEqual({
      page: 1,
      pageSize: 20,
      sortBy: "name",
      sortOrder: "asc",
    });

    const defaulted = defineTableSearch({
      sortBy: ["createdAt", "name"] as const,
      defaultSortBy: "createdAt",
      filters: { keyword: stringFilter },
    });
    expect(defaulted.createControls({}, () => {}).query).toEqual({
      page: 1,
      pageSize: 20,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
  });
});
