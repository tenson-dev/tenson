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

    const history: SerializedTableSearchParams[] = [];
    const controls = createUrlTableControls(
      { page: 3, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      (next) => {
        history.push(next);
      },
    );

    expect(controls.sorting).toEqual([{ id: "name", desc: false }]);
    controls.onPaginationChange({ page: 4, pageSize: 50 });
    controls.onSortingChange((prev) => [{ id: prev[0]!.id, desc: !prev[0]!.desc }]);
    controls.onSortingChange([]);

    expect(history).toEqual([
      { page: 4, pageSize: 50, keyword: "alice", sortBy: "name", sortOrder: "asc" },
      { keyword: "alice", sortBy: "name", sortOrder: "desc" },
      { keyword: "alice" },
    ]);
  });
});
