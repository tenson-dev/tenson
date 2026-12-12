import { describe, expect, it } from "vitest";

import { buildQueryString, parseContentDispositionFileName } from "@/lib/file-transfer";

describe("browser download helpers", () => {
  it("decodes RFC 5987 UTF-8 filenames from Content-Disposition headers", () => {
    const header =
      "attachment; filename=\"____.xlsx\"; filename*=UTF-8''%E7%94%A8%E6%88%B7%E5%88%97%E8%A1%A8_20261207.xlsx";
    expect(parseContentDispositionFileName(header, "fallback.xlsx")).toBe("用户列表_20261207.xlsx");
    expect(
      parseContentDispositionFileName('attachment; filename="users.xlsx"', "fallback.xlsx"),
    ).toBe("users.xlsx");
    expect(
      parseContentDispositionFileName("attachment; filename=users.xlsx", "fallback.xlsx"),
    ).toBe("users.xlsx");
    expect(
      parseContentDispositionFileName(
        'attachment; filename="report \\"Q4\\".xlsx"',
        "fallback.xlsx",
      ),
    ).toBe('report "Q4".xlsx');
    expect(
      parseContentDispositionFileName(
        "attachment; filename=fallback.xlsx; filename*=UTF-8'en'%E6%8A%A5%E5%91%8A.xlsx",
        "fallback.xlsx",
      ),
    ).toBe("报告.xlsx");
    expect(parseContentDispositionFileName(null, "fallback.xlsx")).toBe("fallback.xlsx");
  });

  it("serializes only defined non-empty query parameters", () => {
    expect(
      buildQueryString({
        keyword: "alice",
        deptId: 3,
        status: undefined,
        phone: "   ",
        sortBy: "createdAt",
      }),
    ).toBe("?keyword=alice&deptId=3&sortBy=createdAt");
    expect(buildQueryString({ a: undefined, b: null })).toBe("");
  });
});
