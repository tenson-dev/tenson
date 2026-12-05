import { describe, expect, it } from "vitest";

import {
  createUrlTableControls,
  parseTableSearchParams,
  type SerializedTableSearchParams,
  serializeTableSearchParams,
} from "./table-search";

describe("URL Search Params serialization & restoration for DataTable views", () => {
  it("parses valid pagination, keyword, department, status, and sort parameters", () => {
    expect(
      parseTableSearchParams({
        page: "3",
        pageSize: "50",
        keyword: "  alice  ",
        deptId: "12",
        status: "active",
        sortBy: "createdAt",
        sortOrder: "asc",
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
    const history: SerializedTableSearchParams[] = [];
    const controls = createUrlTableControls({ page: 3, keyword: "alice" }, (next) => {
      history.push(next);
    });

    expect(controls.sorting).toEqual([]);
    controls.onPaginationChange({ page: 4, pageSize: 50 });
    controls.onSortingChange([{ id: "name", desc: false }]);

    expect(history).toEqual([
      { page: 4, pageSize: 50, keyword: "alice" },
      { keyword: "alice", sortBy: "name", sortOrder: "asc" },
    ]);
  });
});
