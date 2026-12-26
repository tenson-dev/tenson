import { describe, expect, it } from "vitest";

import { extractClientIp, findInvalidTrustedProxyCidrs } from "../../../src/lib/http/client-ip";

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

  it("ignores spoofed forwarded headers when remoteAddress is not a trusted proxy and falls back to remoteAddress on direct loopback", () => {
    const spoofed = new Headers({ "x-forwarded-for": "198.51.100.10" });
    expect(extractClientIp(spoofed, ["127.0.0.0/8"], "203.0.113.55")).toBe("203.0.113.55");
    expect(extractClientIp(spoofed, ["127.0.0.0/8"], "127.0.0.1")).toBe("198.51.100.10");
    expect(extractClientIp(new Headers(), ["127.0.0.0/8"], "::ffff:127.0.0.1")).toBe("127.0.0.1");
  });

  it("strips valid RFC 4007 IPv6 zone identifiers (including colon aliases) and rejects malformed zones", () => {
    expect(
      extractClientIp(
        new Headers({ "x-forwarded-for": "fe80::1%eth0, 127.0.0.1" }),
        ["127.0.0.0/8"],
        "127.0.0.1",
      ),
    ).toBe("fe80::1");
    expect(
      extractClientIp(
        new Headers({ "x-forwarded-for": "fe80::1%eth0:1, 127.0.0.1" }),
        ["127.0.0.0/8"],
        "127.0.0.1",
      ),
    ).toBe("fe80::1");
    expect(extractClientIp(new Headers({ "x-real-ip": "fe80::2%en0" }), ["127.0.0.0/8"])).toBe(
      "fe80::2",
    );
    expect(extractClientIp(new Headers({ "x-forwarded-for": "2001:db8::3" }))).toBe("2001:db8::3");
    expect(
      extractClientIp(
        new Headers({ "x-forwarded-for": "2001:0db8:0000:0000:0000:0000:0000:0001" }),
      ),
    ).toBe("2001:db8::1");
    expect(extractClientIp(new Headers({ "x-forwarded-for": "fe80::1%" }))).toBeNull();
    expect(extractClientIp(new Headers({ "x-forwarded-for": "fe80::1%bad zone" }))).toBeNull();
    expect(extractClientIp(new Headers({ "x-forwarded-for": "192.0.2.1%eth0" }))).toBeNull();
    expect(extractClientIp(new Headers({ "x-forwarded-for": "192.0.2.1%eth0:1" }))).toBeNull();
  });
});
