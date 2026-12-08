import * as Sentry from "@sentry/react";
import type { BrowserOptions, ErrorEvent } from "@sentry/react";
import { REDACTED_VALUE } from "@workspace/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  captureAdminException,
  closeAdminSentry,
  initAdminSentry,
  isAdminSentryEnabled,
  sanitizeAdminSentryEvent,
} from "./sentry";

function createInMemoryAdminSentryTransport() {
  const events: ErrorEvent[] = [];

  const transport: NonNullable<BrowserOptions["transport"]> = (options) =>
    Sentry.createTransport(options, async (request) => {
      const text =
        typeof request.body === "string"
          ? request.body
          : Buffer.from(request.body).toString("utf8");
      const lines = text.split("\n").filter(Boolean);

      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { type?: string } & ErrorEvent;
          if (parsed && ("exception" in parsed || "message" in parsed) && !("type" in parsed)) {
            events.push(parsed);
          }
        } catch {
          // Ignore non-JSON envelope lines.
        }
      }

      return { statusCode: 200 };
    });

  return {
    transport,
    events,
  };
}

describe("Spec 09-02 — Admin Sentry SDK integration & redaction", () => {
  afterEach(async () => {
    await closeAdminSentry();
  });

  it("silently no-ops when VITE_SENTRY_DSN is unset", async () => {
    const handle = initAdminSentry({ dsn: undefined });

    expect(handle.enabled).toBe(false);
    expect(isAdminSentryEnabled()).toBe(false);
    expect(captureAdminException(new Error("ignored"))).toBeUndefined();
    expect(await handle.flush()).toBe(true);
    expect(await handle.close()).toBe(true);
  });

  it("sanitizes sensitive headers, fields, and error messages in beforeSend", () => {
    const rawEvent: ErrorEvent = {
      type: undefined,
      message: "Request failed with Bearer admin-secret-token",
      exception: {
        values: [
          {
            type: "Error",
            value: "Form error password=SuperSecretPassword!",
          },
        ],
      },
      request: {
        headers: {
          authorization: "Bearer browser-auth-secret",
          cookie: "sid=secret-cookie",
          "set-cookie": "sid=secret-set-cookie",
          "x-request-id": "req-admin-1",
        },
        cookies: { sid: "secret" },
        data: {
          password: "UserPassword123!",
          phone: "13900001111",
          displayName: "测试用户",
        },
      },
      extra: {
        accessToken: "token-value-123",
        route: "/system/users",
      },
    };
    const sanitized = sanitizeAdminSentryEvent(rawEvent);

    expect(sanitized.message).not.toContain("admin-secret-token");
    expect(sanitized.message).toContain(REDACTED_VALUE);
    expect(sanitized.exception?.values?.[0]?.value).not.toContain("SuperSecretPassword!");
    expect(sanitized.request?.headers?.authorization).toBeUndefined();
    expect(sanitized.request?.headers?.cookie).toBeUndefined();
    expect(sanitized.request?.headers?.["set-cookie"]).toBeUndefined();
    expect(sanitized.request?.headers?.["x-request-id"]).toBe("req-admin-1");
    expect(sanitized.request?.cookies).toBeUndefined();
    expect(JSON.stringify(sanitized.request?.data)).not.toContain("UserPassword123!");
    expect(JSON.stringify(sanitized.request?.data)).not.toContain("13900001111");
    expect(sanitized.extra?.accessToken).toBe(REDACTED_VALUE);
    expect(sanitized.extra?.route).toBe("/system/users");
  });

  it("captures sanitized exceptions with release, route, and scope tags when enabled", async () => {
    const sink = createInMemoryAdminSentryTransport();
    const handle = initAdminSentry({
      dsn: "https://public@sentry.invalid/2",
      environment: "production",
      release: "admin-release-42",
      tracesSampleRate: 0,
      transport: sink.transport,
    });

    expect(handle.enabled).toBe(true);

    captureAdminException(new Error("Render crash token=secret_ui_token"), {
      scope: "router:onCatch",
      route: "/system/users",
      extra: {
        password: "secret_password",
        componentStack: "at UsersPage",
      },
    });

    await handle.flush();

    expect(sink.events).toHaveLength(1);
    const event = sink.events[0];
    expect(event?.tags?.release).toBe("admin-release-42");
    expect(event?.tags?.scope).toBe("router:onCatch");
    expect(event?.tags?.route).toBe("/system/users");
    expect(event?.extra?.password).toBe(REDACTED_VALUE);
    expect(event?.extra?.componentStack).toBe("at UsersPage");
    expect(JSON.stringify(event)).not.toContain("secret_ui_token");
    expect(JSON.stringify(event)).not.toContain("secret_password");
  });
});
