import { describe, expect, it } from "vitest";

import { sanitizeRedirectTarget } from "@/lib/auth/redirect";

describe("sanitizeRedirectTarget", () => {
  it("preserves safe internal relative paths with query and hash", () => {
    expect(sanitizeRedirectTarget("/")).toBe("/");
    expect(sanitizeRedirectTarget("/users?page=2&status=active")).toBe(
      "/users?page=2&status=active",
    );
    expect(sanitizeRedirectTarget("/settings/profile#security")).toBe("/settings/profile#security");
  });

  it("rejects external origins, protocol-relative URLs, dot-segment bypasses, backslash tricks, and schemes", () => {
    expect(sanitizeRedirectTarget("https://evil.com/phish")).toBe("/");
    expect(sanitizeRedirectTarget("http://evil.com")).toBe("/");
    expect(sanitizeRedirectTarget("//evil.com/steal")).toBe("/");
    expect(sanitizeRedirectTarget("/..//evil.com")).toBe("/");
    expect(sanitizeRedirectTarget("/.//evil.com")).toBe("/");
    expect(sanitizeRedirectTarget("/a/..//evil.com")).toBe("/");
    expect(sanitizeRedirectTarget("/\\evil.com")).toBe("/");
    expect(sanitizeRedirectTarget("javascript:alert(1)")).toBe("/");
    expect(sanitizeRedirectTarget("data:text/html,<script>alert(1)</script>")).toBe("/");
    expect(sanitizeRedirectTarget("/path\r\nSet-Cookie: a=1")).toBe("/");
  });

  it("falls back cleanly for empty values and login self-loops", () => {
    expect(sanitizeRedirectTarget("")).toBe("/");
    expect(sanitizeRedirectTarget(undefined)).toBe("/");
    expect(sanitizeRedirectTarget(null)).toBe("/");
    expect(sanitizeRedirectTarget("/login")).toBe("/");
    expect(sanitizeRedirectTarget("/login/")).toBe("/");
    expect(sanitizeRedirectTarget("/LOGIN")).toBe("/");
    expect(sanitizeRedirectTarget("/login/callback")).toBe("/");
    expect(sanitizeRedirectTarget("/login?redirect=/users")).toBe("/");
  });
});
