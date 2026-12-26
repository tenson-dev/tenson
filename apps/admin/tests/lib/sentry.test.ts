import * as Sentry from "@sentry/react";
import type { BrowserOptions, ErrorEvent } from "@sentry/react";
import { REDACTED_VALUE } from "@tenson/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  captureAdminException,
  closeAdminSentry,
  flushAdminSentry,
  initAdminSentry,
  isAdminSentryEnabled,
} from "@/lib/runtime/sentry";
import { reportRouterError } from "@/router";

function createInMemoryAdminSentryTransport() {
  const events: ErrorEvent[] = [];

  const transport: NonNullable<BrowserOptions["transport"]> = (options) =>
    Sentry.createTransport(options, async (request) => {
      const text =
        typeof request.body === "string"
          ? request.body
          : Buffer.from(request.body).toString("utf8");

      for (const line of text.split("\n").filter(Boolean)) {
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

  return { transport, events };
}

describe("Spec 09-02 — Admin Sentry adapter & router error capture", () => {
  afterEach(async () => {
    await closeAdminSentry();
  });

  it("allows router errors and shutdown before initialization", async () => {
    expect(isAdminSentryEnabled()).toBe(false);
    expect(reportRouterError(new Error("ignored"), "router:onCatch")).toBeUndefined();
    expect(await flushAdminSentry()).toBe(true);
    expect(await closeAdminSentry()).toBe(true);
  });

  it("silently no-ops when VITE_SENTRY_DSN is unset", async () => {
    const handle = initAdminSentry({ dsn: undefined });

    expect(handle.enabled).toBe(false);
    expect(isAdminSentryEnabled()).toBe(false);
    expect(captureAdminException(new Error("ignored"))).toBeUndefined();
    expect(await handle.flush()).toBe(true);
    expect(await handle.close()).toBe(true);
  });

  it("captures sanitized exceptions with release, route, and scope tags through @sentry/react", async () => {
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

  it("deduplicates identical Error objects across router:onCatch and router:errorComponent", async () => {
    const sink = createInMemoryAdminSentryTransport();
    const handle = initAdminSentry({
      dsn: "https://public@sentry.invalid/2",
      release: "admin-release-43",
      transport: sink.transport,
    });

    const sharedError = new Error("Duplicate boundary failure");
    const firstId = reportRouterError(sharedError, "router:onCatch", {
      componentStack: "at UsersPage",
    });
    const duplicateId = reportRouterError(sharedError, "router:errorComponent");

    await handle.flush();

    expect(firstId).toBeDefined();
    expect(duplicateId).toBeUndefined();
    expect(sink.events).toHaveLength(1);
    expect(sink.events[0]?.tags?.scope).toBe("router:onCatch");
  });
});
