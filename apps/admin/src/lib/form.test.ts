import { describe, expect, it } from "vitest";

import { isFieldInvalid, toFieldErrors } from "./form";

describe("TanStack Form field error helpers", () => {
  it("flags invalid fields only once touched", () => {
    expect(isFieldInvalid({ isTouched: false, isValid: false })).toBe(false);
    expect(isFieldInvalid({ isTouched: true, isValid: true })).toBe(false);
    expect(isFieldInvalid({ isTouched: true, isValid: false })).toBe(true);
  });

  it("normalizes both Standard Schema issue objects and string errors", () => {
    expect(
      toFieldErrors([
        { message: "请输入用户名" },
        "密码至少 8 位",
        "",
        null,
        undefined,
        { code: "custom" },
      ]),
    ).toEqual([{ message: "请输入用户名" }, { message: "密码至少 8 位" }]);
  });
});
