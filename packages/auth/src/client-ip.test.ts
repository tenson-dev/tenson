import { describe, expect, it } from "vitest";

import { extractClientIp, findInvalidTrustedProxyCidrs } from "./client-ip";

describe("extractClientIp", () => {
  it("extracts a single client IP from x-forwarded-for", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.10" });
    expect(extractClientIp(headers)).toBe("203.0.113.10");
  });

  it("strips trusted right-hand IPv4 and IPv6 proxy hops to prevent leftmost spoofing", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.99, 203.0.113.42, fd00::2, 172.18.0.2, 0:0:0:0:0:0:0:1",
    });
    expect(extractClientIp(headers, ["127.0.0.0/8", "::1/128", "172.16.0.0/12", "fd00::/8"])).toBe(
      "203.0.113.42",
    );
  });

  it("fails closed on malformed hops instead of trusting spoofed leftmost entries", () => {
    const headers = new Headers({
      "x-forwarded-for": "203.0.113.10, garbage, 127.0.0.1",
    });
    expect(extractClientIp(headers, ["127.0.0.0/8"])).toBeNull();
  });

  it("falls through to x-real-ip when all x-forwarded-for hops are trusted proxies", () => {
    const headers = new Headers({
      "x-forwarded-for": "127.0.0.1",
      "x-real-ip": "198.51.100.77",
    });
    expect(extractClientIp(headers, ["127.0.0.0/8"])).toBe("198.51.100.77");
  });

  it("filters trusted proxies on x-real-ip and normalizes IPv4-mapped IPv6 addresses", () => {
    expect(extractClientIp(new Headers({ "x-real-ip": "::ffff:203.0.113.7" }))).toBe("203.0.113.7");
    expect(extractClientIp(new Headers({ "x-real-ip": "127.0.0.1" }), ["127.0.0.0/8"])).toBeNull();
  });

  it("validates CIDR entries for startup configuration checks", () => {
    expect(
      findInvalidTrustedProxyCidrs(["127.0.0.0/8", "::1/128", "fd00::/8", "10.0.0.1"]),
    ).toEqual([]);
    expect(findInvalidTrustedProxyCidrs(["127.0.0.0/33", "not-an-ip", "fd00::/129"])).toEqual([
      "127.0.0.0/33",
      "not-an-ip",
      "fd00::/129",
    ]);
  });

  it("returns null when headers are missing or invalid", () => {
    expect(extractClientIp(new Headers({ "x-forwarded-for": "not-an-ip" }))).toBeNull();
    expect(extractClientIp(null)).toBeNull();
  });
});
