import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import {
  assertSafeNetworkUrl,
  createSafeNetworkFetch,
  isBlockedIpAddress,
  isHostAllowlisted,
  isValidAllowedHostEntry,
  resolveSafeNetworkTarget,
} from "../../src/lib/infra/ssrf";

describe("generalized SSRF guard with allowedHosts", () => {
  it("blocks private, loopback, link-local, metadata, and internal addresses by default", async () => {
    expect(isBlockedIpAddress("127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("10.0.0.5")).toBe(true);
    expect(isBlockedIpAddress("169.254.169.254")).toBe(true);
    expect(isBlockedIpAddress("192.168.1.10")).toBe(true);
    expect(isBlockedIpAddress("::1")).toBe(true);
    expect(isBlockedIpAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isBlockedIpAddress("93.184.216.34")).toBe(false);

    for (const url of [
      "http://127.0.0.1:8080/mcp",
      "http://localhost:3000/mcp",
      "http://169.254.169.254/latest/meta-data",
      "http://gateway.internal/mcp",
      "http://gateway.local/mcp",
      "https://[::1]:8443/mcp",
    ]) {
      await expect(
        assertSafeNetworkUrl(url, {
          invalidUrlErrorKey: "errors.mcpUrlInvalid",
          blockedUrlErrorKey: "errors.mcpUrlBlocked",
        }),
      ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlBlocked" });
    }
  });

  it("only permits public IPv4-mapped addresses and non-reserved IPv6 global unicast", () => {
    for (const address of [
      "::93.184.216.34",
      "::ffff:0:93.184.216.34",
      "64:ff9b::a9fe:a9fe",
      "64:ff9b:1::1",
      "100::1",
      "fec0::1",
      "2001::1",
      "2001:2:0:ffff::1",
      "2001:1f::1",
      "2001:2f::1",
      "2001:db8::1",
      "2002:7f00:1::1",
      "4000::1",
    ])
      expect(isBlockedIpAddress(address), address).toBe(true);
    for (const address of ["::ffff:93.184.216.34", "2001:4860:4860::8888", "2001:2:1::1"])
      expect(isBlockedIpAddress(address), address).toBe(false);
  });

  it("permits explicitly allowlisted hostnames and host:port entries while still enforcing scheme and no credentials", async () => {
    expect(isValidAllowedHostEntry("mcp.internal")).toBe(true);
    expect(isValidAllowedHostEntry("127.0.0.1:43123")).toBe(true);
    expect(isValidAllowedHostEntry("[::1]:8080")).toBe(true);
    expect(isValidAllowedHostEntry("http://evil.com/path")).toBe(false);
    expect(isValidAllowedHostEntry("user:pass@mcp.internal")).toBe(false);

    expect(isHostAllowlisted(new URL("http://127.0.0.1:43123/mcp"), ["127.0.0.1:43123"])).toBe(
      true,
    );
    expect(isHostAllowlisted(new URL("http://127.0.0.1:9999/mcp"), ["127.0.0.1:43123"])).toBe(
      false,
    );

    // Allowlisted loopback target succeeds.
    const ok = await assertSafeNetworkUrl("http://127.0.0.1:43123/mcp", {
      allowedHosts: ["127.0.0.1:43123"],
      invalidUrlErrorKey: "errors.mcpUrlInvalid",
      blockedUrlErrorKey: "errors.mcpUrlBlocked",
    });
    expect(ok.href).toBe("http://127.0.0.1:43123/mcp");

    // Different port on the same IP remains blocked.
    await expect(
      assertSafeNetworkUrl("http://127.0.0.1:9999/mcp", {
        allowedHosts: ["127.0.0.1:43123"],
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      }),
    ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlBlocked" });

    // Non-HTTP scheme and embedded credentials are ALWAYS rejected even when host is allowlisted.
    await expect(
      assertSafeNetworkUrl("http://user:secret@127.0.0.1:43123/mcp", {
        allowedHosts: ["127.0.0.1:43123"],
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      }),
    ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlInvalid" });

    await expect(
      assertSafeNetworkUrl("file:///etc/passwd", {
        allowedHosts: ["127.0.0.1:43123"],
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      }),
    ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlInvalid" });
  });

  it("distinguishes DNS failures from blocked addresses without exposing the hostname", async () => {
    const fetch = createSafeNetworkFetch({
      lookup: async () => {
        throw Object.assign(new Error("temporary DNS failure for vendor.test"), {
          code: "EAI_AGAIN",
        });
      },
    });
    await expect(fetch("https://vendor.test/v1")).rejects.toMatchObject({
      status: 400,
      messageKey: "errors.forbidden",
      cause: { code: "EAI_AGAIN" },
    });
  });

  it("blocks public hostnames that resolve to private IP addresses", async () => {
    await expect(
      assertSafeNetworkUrl("https://rebind.example.test/mcp", {
        lookup: async () => [{ address: "10.1.2.3" }],
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      }),
    ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlBlocked" });

    const allowed = await assertSafeNetworkUrl("https://public.example.test/mcp", {
      lookup: async () => [{ address: "93.184.216.34" }],
      invalidUrlErrorKey: "errors.mcpUrlInvalid",
      blockedUrlErrorKey: "errors.mcpUrlBlocked",
    });
    expect(allowed.hostname).toBe("public.example.test");
  });

  it("pins initialTarget without double DNS lookup and rejects HTTP 3xx redirects without forwarding headers", async () => {
    const receivedAuthHeaders: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      receivedAuthHeaders.push(
        typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
      );
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data" });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const lookup = vi.fn(async () => [{ address: "127.0.0.1" }]);
      const initialTarget = await resolveSafeNetworkTarget(`http://rebind.test:${port}/ok`, {
        allowedHosts: [`rebind.test:${port}`],
        lookup,
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      });
      expect(lookup).toHaveBeenCalledTimes(1);

      const safeFetch = createSafeNetworkFetch({
        initialTarget,
        allowedHosts: [`rebind.test:${port}`],
        lookup,
        invalidUrlErrorKey: "errors.mcpUrlInvalid",
        blockedUrlErrorKey: "errors.mcpUrlBlocked",
      });

      // Consumes initialTarget on first request without a second DNS lookup.
      const okRes = await safeFetch(`http://rebind.test:${port}/ok`, {
        headers: { Authorization: "Bearer test-secret" },
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({ ok: true });
      expect(lookup).toHaveBeenCalledTimes(1);

      // Rejects redirect without following it.
      await expect(
        safeFetch(`http://rebind.test:${port}/redirect`, {
          headers: { Authorization: "Bearer test-secret" },
        }),
      ).rejects.toMatchObject({ status: 400, messageKey: "errors.mcpUrlBlocked" });
      expect(receivedAuthHeaders).toEqual(["Bearer test-secret", "Bearer test-secret"]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((e) => (e ? reject(e) : resolve())),
      );
    }
  });
});
