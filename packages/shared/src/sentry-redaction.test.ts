import { describe, expect, it } from "vitest";

import { REDACTED_VALUE } from "./redaction";
import {
  sanitizeSentryEvent,
  sanitizeSentryHeaders,
  sanitizeSentryQueryString,
  sanitizeSentryUrl,
} from "./sentry-redaction";

describe("sentry-redaction", () => {
  it("strips credential headers and redacts sensitive substrings in safe headers", () => {
    const result = sanitizeSentryHeaders({
      Authorization: "Bearer super-secret-jwt",
      Cookie: "sid=dev-cookie",
      "Set-Cookie": "__Host-sid=secure-cookie; Secure; HttpOnly",
      "X-API-Key": "key-123",
      "X-Custom-Token": "tok-456",
      "X-Request-Id": "req-001",
      "X-Trace-Note": "Bearer inline-secret",
    });

    expect(result).toEqual({
      "X-Request-Id": "req-001",
      "X-Trace-Note": `Bearer ${REDACTED_VALUE}`,
    });
  });

  it("redacts sensitive query parameters and falls back gracefully on invalid URLs via URL.parse", () => {
    const valid = sanitizeSentryUrl(
      "https://admin.example.com/reset?token=secret123&page=2&api_key=k999",
    );
    const parsed = URL.parse(valid);
    expect(parsed).not.toBeNull();
    expect(parsed?.searchParams.get("token")).toBe(REDACTED_VALUE);
    expect(parsed?.searchParams.get("api_key")).toBe(REDACTED_VALUE);
    expect(parsed?.searchParams.get("page")).toBe("2");

    const invalid = sanitizeSentryUrl("/relative/path?password=plain-password");
    expect(invalid).toContain(`password=${REDACTED_VALUE}`);
    expect(invalid).not.toContain("plain-password");
  });

  it("redacts sensitive parameters in raw query strings", () => {
    const sanitized = sanitizeSentryQueryString("?accessToken=tok123&tab=general");
    const params = new URLSearchParams(sanitized);
    expect(params.get("accessToken")).toBe(REDACTED_VALUE);
    expect(params.get("tab")).toBe("general");
  });

  it("sanitizes headers, cookies, env, exception stack frames, extra, user, and breadcrumbs", () => {
    const event = sanitizeSentryEvent({
      message:
        "Failed with password=topsecret sid=inline-dev-cookie __Host-sid=inline-secure-cookie",
      exception: {
        values: [
          {
            value: "Auth error Bearer my-jwt-token",
            stacktrace: {
              frames: [
                {
                  context_line: "const apiKey = 'secret-value'",
                  pre_context: ["password: 'abc'"],
                  post_context: ["return ok"],
                },
              ],
            },
          },
        ],
      },
      request: {
        headers: {
          cookie: "sid=dev-request-cookie; __Host-sid=secure-request-cookie",
          "set-cookie": "__Host-sid=secure-response-cookie; Secure; HttpOnly",
          "x-request-id": "req-1",
        },
        cookies: { sid: "secret", "__Host-sid": "secure-secret" },
        url: "https://example.com/api/users?token=abc&page=1",
        query_string: "token=abc&page=1",
        data: { username: "alice", password: "pw", phone: "13800138000" },
        env: { SENTRY_DSN: "https://dsn", AUTH_SECRET: "auth-secret", NODE_ENV: "production" },
      },
      extra: {
        refreshToken: "ref-123",
        sid: "parsed-dev-cookie",
        "__Host-sid": "parsed-secure-cookie",
        count: 3,
      },
      user: { id: "u1", phone: "13800138000" },
      breadcrumbs: [
        {
          message: "Sent Bearer secret-crumb",
          data: { secret: "crumb-secret", action: "click" },
        },
      ],
    });

    expect(event.message).toContain(REDACTED_VALUE);
    expect(event.message).not.toContain("topsecret");
    expect(event.message).toContain(`sid=${REDACTED_VALUE} __Host-sid=${REDACTED_VALUE}`);
    expect(event.exception?.values?.[0]?.value).not.toContain("my-jwt-token");
    expect(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.pre_context?.[0]).toContain(
      REDACTED_VALUE,
    );
    expect(event.request?.headers).toEqual({ "x-request-id": "req-1" });
    expect("cookies" in (event.request ?? {})).toBe(false);
    expect(event.request?.url).not.toContain("abc");
    expect(event.request?.query_string).not.toContain("abc");
    expect(event.request?.data).toEqual({
      username: "alice",
      password: REDACTED_VALUE,
      phone: REDACTED_VALUE,
    });
    expect(event.request?.env).toEqual({
      SENTRY_DSN: REDACTED_VALUE,
      AUTH_SECRET: REDACTED_VALUE,
      NODE_ENV: "production",
    });
    expect(event.extra).toEqual({
      refreshToken: REDACTED_VALUE,
      sid: REDACTED_VALUE,
      "__Host-sid": REDACTED_VALUE,
      count: 3,
    });
    expect(event.user).toEqual({ id: "u1", phone: REDACTED_VALUE });
    expect(event.breadcrumbs?.[0]?.message).not.toContain("secret-crumb");
    expect(event.breadcrumbs?.[0]?.data).toEqual({
      secret: REDACTED_VALUE,
      action: "click",
    });
  });
});
