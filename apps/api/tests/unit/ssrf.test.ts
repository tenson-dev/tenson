import { describe, expect, it } from "vitest";

import {
  assertSafeNetworkUrl,
  isBlockedIpAddress,
  isHostAllowlisted,
  isValidAllowedHostEntry,
} from "../../src/lib/ssrf";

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
});
