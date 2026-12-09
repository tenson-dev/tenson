import { describe, expect, it } from "vitest";

import { REDACTED_VALUE } from "./redaction";
import {
  clampSampleRate,
  createSentryClient,
  parseSampleRate,
  type SentrySdkAdapter,
  type SentrySdkInitBaseOptions,
} from "./sentry-client";
import type { SentryLikeErrorEvent } from "./sentry-redaction";

function createFakeSentrySdkAdapter() {
  let active = false;
  let lastInitOptions: SentrySdkInitBaseOptions<SentryLikeErrorEvent> | undefined;
  let flushCalls = 0;
  let closeCalls = 0;
  const captured: Array<{
    error: unknown;
    tags: Record<string, string>;
    user?: { id: string };
    extras?: Record<string, unknown>;
  }> = [];

  const adapter: SentrySdkAdapter<Record<string, unknown>, SentryLikeErrorEvent> = {
    init(options) {
      active = true;
      lastInitOptions = options;
    },
    isEnabled() {
      return active;
    },
    withScope(fn) {
      const tags: Record<string, string> = {};
      let user: { id: string } | undefined;
      let extras: Record<string, unknown> | undefined;
      const scope = {
        setTag(key: string, value: string) {
          tags[key] = value;
        },
        setUser(nextUser: { id: string }) {
          user = nextUser;
        },
        setExtras(nextExtras: Record<string, unknown>) {
          extras = nextExtras;
        },
      };
      const result = fn(scope);
      const latest = captured[captured.length - 1];
      if (latest) {
        Object.assign(latest.tags, tags);
        latest.user = user;
        latest.extras = extras;
      }
      return result;
    },
    captureException(error) {
      captured.push({ error, tags: {} });
      return `evt-${captured.length}`;
    },
    async flush() {
      flushCalls += 1;
      return true;
    },
    async close() {
      closeCalls += 1;
      active = false;
      return true;
    },
  };

  return {
    adapter,
    captured,
    get lastInitOptions() {
      return lastInitOptions;
    },
    get flushCalls() {
      return flushCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
  };
}

describe("sentry-client", () => {
  it("clamps and parses sample rates into [0, 1]", () => {
    expect(clampSampleRate(0.25)).toBe(0.25);
    expect(clampSampleRate(-0.5)).toBe(0);
    expect(clampSampleRate(1.5)).toBe(0);
    expect(clampSampleRate(Number.NaN)).toBe(0);
    expect(parseSampleRate("0.5")).toBe(0.5);
    expect(parseSampleRate("invalid")).toBe(0);
    expect(parseSampleRate(undefined)).toBe(0);
  });

  it("returns an inert no-op handle when DSN and custom transport are both unset", async () => {
    const fake = createFakeSentrySdkAdapter();
    const client = createSentryClient(fake.adapter);

    const handle = client.init({ dsn: "   " });
    expect(handle.enabled).toBe(false);
    expect(client.isEnabled()).toBe(false);
    expect(fake.lastInitOptions).toBeUndefined();
    expect(client.captureException(new Error("ignored"))).toBeUndefined();
    expect(await handle.flush()).toBe(true);
    expect(await handle.close()).toBe(true);
    expect(fake.flushCalls).toBe(0);
    expect(fake.closeCalls).toBe(0);
  });

  it("wires beforeSend redaction, scope tag/extra sanitization, object dedup, and close reset", async () => {
    const fake = createFakeSentrySdkAdapter();
    const client = createSentryClient(fake.adapter);

    const handle = client.init({
      dsn: "https://public@sentry.invalid/99",
      environment: "production",
      release: "sha-001",
      tracesSampleRate: 0.2,
    });

    expect(handle.enabled).toBe(true);
    expect(client.isEnabled()).toBe(true);
    expect(fake.lastInitOptions?.tracesSampleRate).toBe(0.2);

    const sanitized = fake.lastInitOptions?.beforeSend({
      message: "Leak Bearer secret-token",
      request: {
        headers: { authorization: "Bearer x", "x-request-id": "req-1" },
        url: "https://example.com/a?token=abc&ok=1",
      },
    });
    expect(sanitized?.message).toContain(REDACTED_VALUE);
    expect(sanitized?.request?.headers).toEqual({ "x-request-id": "req-1" });
    expect(sanitized?.request?.url).not.toContain("abc");

    const err = new Error("boom");
    const firstId = client.captureException(err, {
      scope: "router:onCatch",
      userId: "u-1",
      tags: { route: "/users", empty: "", skipped: null },
      extra: { password: "secret", page: 2 },
      deduplicateObject: true,
    });
    const duplicateId = client.captureException(err, {
      scope: "router:errorComponent",
      deduplicateObject: true,
    });

    expect(firstId).toBe("evt-1");
    expect(duplicateId).toBeUndefined();
    expect(fake.captured).toHaveLength(1);
    expect(fake.captured[0]?.tags).toEqual({
      userId: "u-1",
      release: "sha-001",
      scope: "router:onCatch",
      route: "/users",
    });
    expect(fake.captured[0]?.user).toEqual({ id: "u-1" });
    expect(fake.captured[0]?.extras).toEqual({
      password: REDACTED_VALUE,
      page: 2,
    });

    expect(await handle.flush()).toBe(true);
    expect(fake.flushCalls).toBe(1);

    expect(await handle.close()).toBe(true);
    expect(fake.closeCalls).toBe(1);
    expect(client.isEnabled()).toBe(false);
    expect(client.captureException(new Error("after-close"))).toBeUndefined();
  });
});
