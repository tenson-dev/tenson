import { REDIS_AUTH_PREFIX } from "@workspace/auth/server";
import { REDACTED_VALUE } from "@workspace/shared";
import { describe, expect, it } from "vitest";

import {
  getRedisNamespace,
  REDIS_KEY_PREFIXES,
  REDIS_NAMESPACE_IDS,
  REDIS_NAMESPACES,
  resolveRedisNamespaceForRawKey,
} from "./redis-namespaces";

describe("redis-namespaces registry", () => {
  it("registers every namespace ID with a unique non-overlapping prefix", () => {
    expect(REDIS_NAMESPACES.map((spec) => spec.id).sort()).toEqual([...REDIS_NAMESPACE_IDS].sort());
    expect(REDIS_KEY_PREFIXES.auth).toBe(REDIS_AUTH_PREFIX);

    const prefixes = REDIS_NAMESPACES.map((spec) => spec.prefix);
    for (let i = 0; i < prefixes.length; i += 1) {
      for (let j = i + 1; j < prefixes.length; j += 1) {
        const a = prefixes[i]!;
        const b = prefixes[j]!;
        expect(a.startsWith(b) || b.startsWith(a)).toBe(false);
      }
    }
  });

  it("resolves controlled raw keys and rejects bare prefixes or unknown namespaces", () => {
    expect(resolveRedisNamespaceForRawKey("authz:user:u1")?.id).toBe("authz");
    expect(resolveRedisNamespaceForRawKey("dict:type:sys_status")?.id).toBe("dict");
    expect(resolveRedisNamespaceForRawKey("config:key:site.name")?.id).toBe("config");
    expect(resolveRedisNamespaceForRawKey("rl:general:ip:127.0.0.1")?.id).toBe("rateLimit");
    expect(resolveRedisNamespaceForRawKey("idemp:abc123")?.id).toBe("idempotency");
    expect(resolveRedisNamespaceForRawKey("ba:token-value")?.id).toBe("auth");
    expect(resolveRedisNamespaceForRawKey("bull:scheduled-jobs:meta")?.id).toBe("bull");

    expect(resolveRedisNamespaceForRawKey("ba:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("bull:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("authz:user:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("uncontrolled:secret")).toBeNull();
  });

  it("enforces opaque handles, display masking, and fail-closed redaction for auth keys", () => {
    const auth = getRedisNamespace("auth")!;
    expect(auth.sensitive).toBe(true);
    expect(auth.requireOpaqueHandle).toBe(true);

    expect(auth.formatDisplayKey("ba:abcdefghijklmnop")).toBe("ba:abcd****mnop");
    expect(auth.formatDisplayKey("ba:short")).toBe("ba:****");
    expect(auth.formatDisplayKey("ba:active-sessions-user-1")).toBe("ba:active-sessions-user-1");
    expect(auth.formatDisplayKey("ba:rate-limit:ip")).toBe("ba:rate-limit:ip");

    expect(auth.redactPreview("raw-non-json-token", "ba:abc")).toEqual({
      preview: REDACTED_VALUE,
      redacted: true,
    });
    expect(auth.redactPreview('["raw-token-1"]', "ba:abc")).toEqual({
      preview: REDACTED_VALUE,
      redacted: true,
    });
    const sessionPreview = auth.redactPreview(
      JSON.stringify({ session: { id: "s1", token: "secret-tok" } }),
      "ba:abc",
    );
    expect(sessionPreview.redacted).toBe(true);
    expect(sessionPreview.preview).not.toContain("secret-tok");
    expect(sessionPreview.preview).toContain(REDACTED_VALUE);
  });

  it("redacts nested JSON response bodies in idempotency snapshots", () => {
    const idemp = getRedisNamespace("idempotency")!;
    expect(idemp.sensitive).toBe(true);
    expect(idemp.requireOpaqueHandle).toBe(false);

    const result = idemp.redactPreview(
      JSON.stringify({
        state: "completed",
        body: JSON.stringify({ user: "alice", password: "Password123!" }),
      }),
      "idemp:fp1",
    );
    expect(result.redacted).toBe(true);
    expect(result.preview).not.toContain("Password123!");
    expect(result.preview).toContain(REDACTED_VALUE);

    const nonJsonBody = idemp.redactPreview(
      JSON.stringify({ state: "completed", body: "plain-text-response" }),
      "idemp:fp2",
    );
    expect(nonJsonBody.redacted).toBe(true);
    expect(nonJsonBody.preview).not.toContain("plain-text-response");
  });

  it("redacts sensitive config keys while passing through non-sensitive config entries", () => {
    const config = getRedisNamespace("config")!;
    const secretConfig = config.redactPreview(
      JSON.stringify({ configKey: "smtp.api_secret", configValue: "top-secret-val" }),
      "config:key:smtp.api_secret",
    );
    expect(secretConfig.redacted).toBe(true);
    expect(secretConfig.preview).not.toContain("top-secret-val");
    expect(secretConfig.preview).toContain(REDACTED_VALUE);

    const publicConfig = config.redactPreview(
      JSON.stringify({ configKey: "site.title", configValue: "TanStack Admin" }),
      "config:key:site.title",
    );
    expect(publicConfig.redacted).toBe(false);
    expect(publicConfig.preview).toContain("TanStack Admin");
  });

  it("marks bull namespace as read-only while keeping cache namespaces writable", () => {
    const bull = getRedisNamespace("bull");
    expect(bull).toBeDefined();
    expect(bull?.prefix).toBe("bull:");
    expect(bull?.readOnly).toBe(true);

    const dict = getRedisNamespace("dict");
    expect(dict?.readOnly).toBe(false);
  });
});
