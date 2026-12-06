import { describe, expect, it } from "vitest";

import {
  buildSortingState,
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "./table-search";

describe("URL Search Params serialization & restoration for DataTable views", () => {
  it("parses valid pagination, keyword, department, status, isBuiltin, and sort parameters", () => {
    expect(
      parseTableSearchParams({
        page: "3",
        pageSize: "50",
        keyword: "  alice  ",
        deptId: "12",
        status: "active",
        isBuiltin: "true",
        sortBy: "createdAt",
        sortOrder: "asc",
      }),
    ).toEqual({
      page: 3,
      pageSize: 50,
      keyword: "alice",
      deptId: 12,
      status: "active",
      isBuiltin: "true",
      sortBy: "createdAt",
      sortOrder: "asc",
    });
  });

  it("falls back safely on invalid or out-of-range values", () => {
    expect(
      parseTableSearchParams({
        page: "-5",
        pageSize: "999",
        deptId: "abc",
        keyword: "   ",
        sortOrder: "invalid",
      }),
    ).toEqual({
      page: 1,
      pageSize: 100,
      sortOrder: "desc",
    });
  });

  it("round-trips serialized query state cleanly while omitting defaults", () => {
    const serialized = serializeTableSearchParams({
      page: 2,
      pageSize: 20,
      keyword: "研发",
      deptId: 5,
      sortBy: "name",
      sortOrder: "asc",
    });

    expect(serialized).toEqual({
      page: 2,
      keyword: "研发",
      deptId: 5,
      sortBy: "name",
      sortOrder: "asc",
    });

    expect(parseTableSearchParams(serialized)).toEqual({
      page: 2,
      pageSize: 20,
      keyword: "研发",
      deptId: 5,
      sortBy: "name",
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

    let current: SerializedTableSearchParams = {
      page: 3,
      keyword: "alice",
      sortBy: "name",
      sortOrder: "asc",
    };
    const history: SerializedTableSearchParams[] = [];
    const { tableState } = createUrlTableControls(current, (update) => {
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
    tableState.onSortingChange((prev) => [{ id: prev[0]!.id, desc: !prev[0]!.desc }]);
    tableState.onSortingChange([]);

    expect(history).toEqual([
      { page: 4, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "desc" },
      { pageSize: 50, keyword: "alice" },
    ]);
  });

  it("restores toolbar state and preserves other URL parameters when typing or clearing a filter", () => {
    let current: SerializedTableSearchParams = {
      page: 4,
      pageSize: 50,
      status: "draft",
      noticeType: "announcement",
      sortBy: "publishedAt",
      sortOrder: "desc",
    };
    const { tableState } = createUrlTableControls(current, (update) => {
      current = update(current);
    });

    expect(tableState.globalFilter).toBe("");
    expect(tableState.columnFilters).toEqual([
      { id: "status", value: "draft" },
      { id: "noticeType", value: "announcement" },
    ]);

    tableState.onColumnFiltersChange((filters) =>
      filters.map((filter) =>
        filter.id === "status" ? { ...filter, value: "published" } : filter,
      ),
    );
    tableState.onGlobalFilterChange("  holiday  ");
    expect(current).toEqual({
      keyword: "holiday",
      noticeType: "announcement",
      pageSize: 50,
      sortBy: "publishedAt",
      sortOrder: "desc",
      status: "published",
    });

    tableState.onGlobalFilterChange("");
    tableState.onColumnFiltersChange((filters) =>
      filters.filter((filter) => filter.id !== "noticeType"),
    );
    expect(current).toEqual({
      pageSize: 50,
      sortBy: "publishedAt",
      sortOrder: "desc",
      status: "published",
    });
  });
});
