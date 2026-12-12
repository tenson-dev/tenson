import { escapeLikePattern, toContainsLikePattern } from "@workspace/db";
import { describe, expect, it } from "vitest";

describe("PostgreSQL LIKE / ILIKE pattern escaping", () => {
  it("escapes %, _, and backslash literally", () => {
    expect(escapeLikePattern("plain")).toBe("plain");
    expect(escapeLikePattern("100%")).toBe("100\\%");
    expect(escapeLikePattern("sys_user")).toBe("sys\\_user");
    expect(escapeLikePattern("a\\b%c_d")).toBe("a\\\\b\\%c\\_d");
  });

  it("trims and wraps escaped keywords in contains wildcards", () => {
    expect(toContainsLikePattern("  100%_test  ")).toBe("%100\\%\\_test%");
  });
});
