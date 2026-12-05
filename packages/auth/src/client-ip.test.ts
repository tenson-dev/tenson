import { describe, expect, it } from "vitest";

import { extractClientIp } from "./client-ip";

describe("extractClientIp", () => {
  it("extracts a single client IP from x-forwarded-for", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.10" });
    expect(extractClientIp(headers)).toBe("203.0.113.10");
  });

  it("strips trusted right-hand proxy hops to prevent leftmost spoofing", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.99, 203.0.113.42, 172.18.0.2, 127.0.0.1",
    });
    expect(extractClientIp(headers, ["127.0.0.0/8", "172.16.0.0/12"])).toBe("203.0.113.42");
  });

  it("normalizes IPv4-mapped IPv6 addresses", () => {
    const headers = new Headers({ "x-real-ip": "::ffff:203.0.113.7" });
    expect(extractClientIp(headers)).toBe("203.0.113.7");
  });

  it("returns null when headers are missing or invalid", () => {
    expect(extractClientIp(new Headers({ "x-forwarded-for": "not-an-ip" }))).toBeNull();
    expect(extractClientIp(null)).toBeNull();
  });
});
