import { describe, expect, it } from "vitest";

import { createAdminColorScheme, readAdminColorScheme } from "@/lib/layout/color-scheme";

describe("Admin color scheme", () => {
  it.each(["light", "dark", "system"] as const)("reads %s from the request cookie", (value) => {
    expect(readAdminColorScheme(`session=example; admin-color-scheme=${value}`)).toBe(value);
  });

  it("follows the system when the request has no supported saved scheme", () => {
    expect(readAdminColorScheme()).toBe("system");
    expect(readAdminColorScheme("admin-color-scheme=invalid")).toBe("system");
  });

  it("keeps independently initialized requests isolated", () => {
    const first = createAdminColorScheme(readAdminColorScheme("admin-color-scheme=dark"));
    const second = createAdminColorScheme(readAdminColorScheme("admin-color-scheme=light"));

    first.set("system");

    expect(first.get().value).toBe("system");
    expect(second.get()).toMatchObject({ value: "light", resolved: "light" });
  });
});
