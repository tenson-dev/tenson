import { describe, expect, it } from "vitest";

import { type CurrentSession, evaluateProtectedRoute } from "./auth-guard";

const sampleSession: CurrentSession = {
  userId: "user_1",
  sessionId: "sess_1",
  username: "alice",
  name: "Alice",
  email: "alice@example.com",
  deptId: 10,
  impersonatedBy: null,
};

describe("evaluateProtectedRoute", () => {
  it("redirects unauthenticated requests to /login and preserves valid internal path", () => {
    expect(evaluateProtectedRoute(null, "/system/users?page=2")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: { redirect: "/system/users?page=2" },
    });
  });

  it("omits redirect query param when unauthenticated target is root or unsafe", () => {
    expect(evaluateProtectedRoute(null, "/")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: {},
    });

    expect(evaluateProtectedRoute(null, "https://evil.com/steal")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: {},
    });
  });

  it("allows authenticated sessions and preserves impersonatedBy metadata", () => {
    const impersonated: CurrentSession = {
      ...sampleSession,
      impersonatedBy: "super_admin_1",
    };

    expect(evaluateProtectedRoute(impersonated, "/")).toEqual({
      allowed: true,
      session: impersonated,
    });
  });
});
