import { describe, expect, it } from "vitest";

import { getUserInitials } from "@/components/layout/user-menu";

describe("getUserInitials", () => {
  it("uses the first character for CJK names", () => {
    expect(getUserInitials("超级管理员", "admin@example.com")).toBe("超");
    expect(getUserInitials("山田太郎", "yamada@example.com")).toBe("山");
  });

  it("uses first letters of the first two words for multi-word Latin names", () => {
    expect(getUserInitials("Jane Doe", "jane@example.com")).toBe("JD");
    expect(getUserInitials("  alice   smith  ", "alice@example.com")).toBe("AS");
  });

  it("uses the first two characters for single-word Latin names", () => {
    expect(getUserInitials("admin", "admin@example.com")).toBe("AD");
  });

  it("falls back to email or question mark when name is empty", () => {
    expect(getUserInitials("   ", "admin@example.com")).toBe("A");
    expect(getUserInitials("", "")).toBe("?");
  });
});
