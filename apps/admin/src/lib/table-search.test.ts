import { describe, expect, it } from "vitest";

import { parseTableSearchParams, serializeTableSearchParams } from "./table-search";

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
});
