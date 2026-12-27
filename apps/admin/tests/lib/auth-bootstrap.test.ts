import { PERMISSIONS } from "@tenson/shared";
import { publicSettingsDefaults } from "@tenson/shared/settings";
import { describe, expect, it, vi } from "vitest";

import {
  type AdminBootstrap,
  createAdminAuthBootstrap,
  evaluateProtectedRoute,
  requireAuthAction,
} from "@/lib/auth/auth-bootstrap";

const sampleBootstrap: AdminBootstrap = {
  userId: "user_1",
  sessionId: "sess_1",
  username: "alice",
  name: "Alice",
  email: "alice@example.com",
  deptId: 10,
  impersonatedBy: null,
  departmentName: "研发部",
  roleNames: ["部门管理员"],
  hasPhone: false,
  locale: null,
  timezone: null,
  phoneMasked: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  authz: {
    userId: "user_1",
    deptId: 10,
    deptPath: "1.10",
    deptName: "研发部",
    isSuperAdmin: false,
    roleCodes: ["dept_mgr"],
    permissions: [PERMISSIONS.SYSTEM_USER_LIST],
    dataScopes: [{ roleId: 2, roleCode: "dept_mgr", dataScope: "DEPT", customDeptIds: [] }],
  },
};

describe("Admin auth bootstrap & protected route guards", () => {
  it("only admits the required action and preserves the destination across redirects", () => {
    const search = { redirect: "/system/users?page=2" };
    const password = { status: "password-change-required", action: "changePassword" } as const;
    const mfa = { status: "mfa-setup-required", action: "setupMfa" } as const;

    expect(() => requireAuthAction(password, password.status, search)).not.toThrow();
    expect(() => requireAuthAction(mfa, mfa.status, search)).not.toThrow();
    expect(() => requireAuthAction(password, mfa.status, search)).toThrow(
      expect.objectContaining({
        options: expect.objectContaining({ to: "/change-password", search }),
      }),
    );
    expect(() => requireAuthAction(mfa, password.status, search)).toThrow(
      expect.objectContaining({ options: expect.objectContaining({ to: "/mfa-setup", search }) }),
    );
    expect(() => requireAuthAction({ status: "unauthenticated" }, mfa.status, search)).toThrow(
      expect.objectContaining({ options: expect.objectContaining({ to: "/login", search }) }),
    );
    expect(() =>
      requireAuthAction({ status: "ok", data: sampleBootstrap }, password.status, search),
    ).toThrow(
      expect.objectContaining({ options: expect.objectContaining({ href: search.redirect }) }),
    );
  });

  it("redirects unauthenticated requests to /login and preserves valid internal paths", () => {
    expect(evaluateProtectedRoute({ status: "unauthenticated" }, "/system/users?page=2")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: { redirect: "/system/users?page=2" },
    });
  });

  it.each(["changePassword", "stopImpersonation"])(
    "preserves the required %s action and the intended page for a restricted Session",
    async (action) => {
      const bootstrap = createAdminAuthBootstrap({
        baseUrl: "https://admin.example",
        fetch: async () =>
          Response.json(
            {
              code: "FORBIDDEN",
              message: "Change your password to continue.",
              messageKey: "errors.passwordChangeRequired",
              messageParams: { action },
            },
            { status: 403 },
          ),
      });
      const session = await bootstrap.getBootstrap();
      expect(session).toEqual({ status: "password-change-required", action });
      expect(evaluateProtectedRoute(session, "/system/users?page=2")).toEqual({
        allowed: false,
        redirectTo: "/change-password",
        search: { redirect: "/system/users?page=2" },
      });
    },
  );

  it.each(["setupMfa", "stopImpersonation"])(
    "preserves the required %s action and redirects to /mfa-setup when MFA enrollment is mandatory",
    async (action) => {
      const bootstrap = createAdminAuthBootstrap({
        baseUrl: "https://admin.example",
        fetch: async () =>
          Response.json(
            {
              code: "FORBIDDEN",
              message: "Set up multi-factor authentication (MFA) to continue.",
              messageKey: "errors.mfaSetupRequired",
              messageParams: { action },
            },
            { status: 403 },
          ),
      });
      const session = await bootstrap.getBootstrap();
      expect(session).toEqual({ status: "mfa-setup-required", action });
      expect(evaluateProtectedRoute(session, "/system/users?page=2")).toEqual({
        allowed: false,
        redirectTo: "/mfa-setup",
        search: { redirect: "/system/users?page=2" },
      });
    },
  );

  it("omits redirect query param when unauthenticated target is root or unsafe", () => {
    expect(evaluateProtectedRoute({ status: "unauthenticated" }, "/")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: {},
    });

    expect(evaluateProtectedRoute({ status: "unauthenticated" }, "https://evil.com/steal")).toEqual(
      {
        allowed: false,
        redirectTo: "/login",
        search: {},
      },
    );
  });

  it("loads the Session once and appends every renewal Cookie to the SSR response", async () => {
    const forwarded = new Headers();
    const responseHeaders = new Headers({ "set-cookie": "admin-theme=light; Path=/" });
    const apiCookies = new Headers();
    apiCookies.append("set-cookie", "sid=renewed; Path=/; HttpOnly");
    apiCookies.append("set-cookie", "other=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/");
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe("http://api.internal:3001/api/me");
      request.headers.forEach((value, name) => forwarded.set(name, value));
      return Response.json(sampleBootstrap, { headers: apiCookies });
    });
    const requestHeaders = new Headers({
      cookie: "sid=active; admin-locale=ja-JP; admin-timezone=browser%3AAsia%2FTokyo",
      "accept-language": "en-US,fr;q=0.5",
      "x-forwarded-for": "192.0.2.1",
      "x-real-ip": "192.0.2.2",
      "user-agent": "Admin browser",
      "x-request-id": "request-1",
      "x-ignored": "secret",
    });
    const bootstrap = createAdminAuthBootstrap({
      fetch,
      getSsrContext: () => ({
        baseUrl: "http://api.internal:3001",
        readHeader: (name: string) => requestHeaders.get(name) ?? undefined,
        readResponseCookies: () => responseHeaders.getSetCookie(),
        setResponseCookies: (cookies) => {
          responseHeaders.delete("set-cookie");
          for (const cookie of cookies) responseHeaders.append("set-cookie", cookie);
        },
      }),
    });

    const result = await bootstrap.getBootstrap();
    expect(result).toEqual({ status: "ok", data: sampleBootstrap });
    expect(fetch).toHaveBeenCalledOnce();
    const { authz, ...session } = sampleBootstrap;
    expect(evaluateProtectedRoute(result, "/")).toEqual({ allowed: true, session, authz });

    for (const name of ["cookie", "x-forwarded-for", "x-real-ip", "user-agent", "x-request-id"]) {
      expect(forwarded.get(name)).toBe(requestHeaders.get(name));
    }
    expect(forwarded.get("accept-language")).toBe("ja-JP");
    expect(forwarded.get("x-browser-accept-language")).toBe("en-US,fr;q=0.5");
    expect(forwarded.has("x-timezone")).toBe(false);
    expect(forwarded.has("x-ignored")).toBe(false);
    expect(responseHeaders.getSetCookie()).toEqual([
      "admin-theme=light; Path=/",
      "sid=renewed; Path=/; HttpOnly",
      "other=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/",
    ]);
  });

  it("uses browser request preferences and validates the Authorization Snapshot during refresh", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe("https://admin.example/api/authz/me");
      expect(request.credentials).toBe("include");
      expect(request.headers.get("accept-language")).toBe("en-US");
      expect(request.headers.get("x-timezone")).toBe("America/New_York");
      return Response.json(sampleBootstrap.authz);
    });
    const bootstrap = createAdminAuthBootstrap({
      fetch,
      baseUrl: "https://admin.example",
      getHeaders: () => ({ "accept-language": "en-US", "x-timezone": "America/New_York" }),
    });
    await expect(bootstrap.refreshAuthz()).resolves.toEqual({
      status: "ok",
      data: sampleBootstrap.authz,
    });
  });

  it("skips protected SSR requests without a Cookie and still loads public auth configuration", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe("http://api.internal:3001/api/auth-config");
      expect(request.headers.get("x-browser-accept-language")).toBe("en-US");
      expect(request.headers.get("x-timezone")).toBe("Europe/London");
      expect(request.headers.has("accept-language")).toBe(false);
      return Response.json({
        mailConfigured: true,
        captcha: { provider: "cloudflare-turnstile", siteKey: "public-key" },
      });
    });
    const headers = new Headers({ "x-timezone": "Europe/London", "accept-language": "en-US" });
    const setResponseCookies = vi.fn();
    const bootstrap = createAdminAuthBootstrap({
      fetch,
      getSsrContext: () => ({
        baseUrl: "http://api.internal:3001",
        readHeader: (name) => headers.get(name) ?? undefined,
        readResponseCookies: () => [],
        setResponseCookies,
      }),
    });

    await expect(bootstrap.getBootstrap()).resolves.toEqual({ status: "unauthenticated" });
    await expect(bootstrap.refreshAuthz()).resolves.toEqual({ status: "unauthenticated" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(bootstrap.getAuthConfig()).resolves.toEqual({
      mailConfigured: true,
      captcha: { provider: "cloudflare-turnstile", siteKey: "public-key" },
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(setResponseCookies).not.toHaveBeenCalled();
  });

  it("prefers an explicit SSR Time Zone over the Cookie", async () => {
    const headers = new Headers({
      cookie: "sid=active; admin-timezone=Asia%2FTokyo",
      "x-timezone": "Europe/London",
    });
    const bootstrap = createAdminAuthBootstrap({
      fetch: async (input) => {
        expect(new Request(input).headers.get("x-timezone")).toBe("Europe/London");
        return Response.json(sampleBootstrap);
      },
      getSsrContext: () => ({
        baseUrl: "http://api.internal:3001",
        readHeader: (name) => headers.get(name) ?? undefined,
        readResponseCookies: () => [],
        setResponseCookies: vi.fn(),
      }),
    });
    await expect(bootstrap.getBootstrap()).resolves.toMatchObject({ status: "ok" });
  });

  it("redirects to login on HTTP 401 from either protected endpoint", async () => {
    const bootstrap = createAdminAuthBootstrap({
      fetch: async () => new Response(null, { status: 401 }),
      baseUrl: "https://admin.example",
    });
    const result = await bootstrap.getBootstrap();
    expect(result).toEqual({ status: "unauthenticated" });
    expect(evaluateProtectedRoute(result, "/system/roles")).toMatchObject({
      allowed: false,
      redirectTo: "/login",
    });
    await expect(bootstrap.refreshAuthz()).resolves.toEqual({ status: "unauthenticated" });
  });

  it("exposes HTTP 403 and the request ID without treating the Session as expired", async () => {
    const bootstrap = createAdminAuthBootstrap({
      fetch: async () =>
        Response.json(
          { code: "FORBIDDEN", message: "Forbidden", requestId: "permission-request" },
          { status: 403 },
        ),
      baseUrl: "https://admin.example",
    });
    const result = await bootstrap.getBootstrap();
    expect(() => evaluateProtectedRoute(result, "/system/roles")).toThrow(
      expect.objectContaining({ statusCode: 403, requestId: "permission-request" }),
    );
    await expect(bootstrap.refreshAuthz()).resolves.toMatchObject({
      status: "error",
      statusCode: 403,
      requestId: "permission-request",
    });
  });

  it.each([
    {
      scenario: "HTTP 503",
      fetch: async () => new Response(null, { status: 503 }),
      result: { status: "error", statusCode: 503, requestId: null },
    },
    {
      scenario: "network failure",
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      result: { status: "error", statusCode: 503, requestId: null },
    },
    {
      scenario: "invalid JSON",
      fetch: async () => new Response("<html>Error</html>"),
      result: { status: "error", statusCode: 502, requestId: null },
    },
    {
      scenario: "malformed payload",
      fetch: async () => Response.json({ name: "missing identity and permissions" }),
      result: { status: "error", statusCode: 502, requestId: null },
    },
  ])("fails closed for $scenario on both protected endpoints", async ({ fetch, result }) => {
    const bootstrap = createAdminAuthBootstrap({ fetch, baseUrl: "https://admin.example" });
    const actual = await bootstrap.getBootstrap();
    expect(actual).toEqual(result);
    expect(() => evaluateProtectedRoute(actual, "/system/roles")).toThrow(
      "Failed to load the Admin Session",
    );
    await expect(bootstrap.refreshAuthz()).resolves.toEqual(result);
  });

  it.each([
    { ...sampleBootstrap, authz: undefined },
    { ...sampleBootstrap, authz: { ...sampleBootstrap.authz, userId: "different-user" } },
    { ...sampleBootstrap, authz: { ...sampleBootstrap.authz, permissions: null } },
    { ...sampleBootstrap, sessionId: "" },
    { ...sampleBootstrap, username: null },
  ])(
    "rejects invalid Session or Authorization Snapshot data in a successful /api/me response",
    async (payload) => {
      const bootstrap = createAdminAuthBootstrap({
        fetch: async () => Response.json(payload),
        baseUrl: "https://admin.example",
      });
      await expect(bootstrap.getBootstrap()).resolves.toEqual({
        status: "error",
        statusCode: 502,
        requestId: null,
      });
    },
  );

  it.each([
    () => new Response(null, { status: 500 }),
    () => Response.json({ captcha: { provider: "unexpected", siteKey: "key" } }),
    () => {
      throw new TypeError("Failed to fetch");
    },
  ])("uses the public auth configuration default when the endpoint fails", async (respond) => {
    const bootstrap = createAdminAuthBootstrap({
      fetch: async () => respond(),
      baseUrl: "https://admin.example",
    });
    await expect(bootstrap.getAuthConfig()).resolves.toEqual({
      mailConfigured: false,
      captcha: { provider: "none", siteKey: null },
    });
  });
  it("loads public System Settings through the SSR client without a Session Cookie", async () => {
    const settings = {
      ...publicSettingsDefaults,
      siteName: "North Star",
      defaultLocale: "ja-JP",
      defaultTimezone: "Europe/Paris",
    };
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const request = new Request(input);
      expect(request.url).toBe("http://api.internal:3001/api/public/settings");
      expect(request.cache).toBe("no-store");
      expect(request.headers.get("x-forwarded-for")).toBe("192.0.2.4");
      expect(request.headers.has("cookie")).toBe(false);
      return Response.json({ ...settings, internalValue: "invisible" });
    });
    const bootstrap = createAdminAuthBootstrap({
      fetch,
      getSsrContext: () => ({
        baseUrl: "http://api.internal:3001",
        readHeader: (name) => (name === "x-forwarded-for" ? "192.0.2.4" : undefined),
        readResponseCookies: () => [],
        setResponseCookies: vi.fn(),
      }),
    });
    await expect(
      Promise.all([bootstrap.getBootstrap(), bootstrap.getPublicSettings()]),
    ).resolves.toEqual([{ status: "unauthenticated" }, settings]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    () => new Response(null, { status: 503 }),
    () => Response.json({ siteName: "" }),
    () => {
      throw new DOMException("settings request expired", "TimeoutError");
    },
  ])("uses the registry defaults if loading public System Settings fails", async (respond) => {
    const bootstrap = createAdminAuthBootstrap({
      fetch: async () => respond(),
      baseUrl: "https://admin.example",
    });
    await expect(bootstrap.getPublicSettings()).resolves.toEqual(publicSettingsDefaults);
  });
});
