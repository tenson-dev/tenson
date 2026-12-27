import { REDACTED_VALUE } from "@tenson/shared";
import { describe, expect, it } from "vitest";

import {
  getRedisNamespace,
  REDIS_KEY_PREFIXES,
  REDIS_NAMESPACE_IDS,
  REDIS_NAMESPACES,
  resolveRedisNamespaceForRawKey,
} from "../../../src/lib/redis/namespaces";

describe("redis-namespaces registry", () => {
  it("keeps each batch in one Redis Cluster slot and its generation outside the clearable prefix", () => {
    for (const namespace of REDIS_NAMESPACES) {
      const tag = namespace.prefix.match(/\{([^{}]+)\}/)?.[1];
      expect(tag, namespace.id).toBeTruthy();
      if (!["authz", "dict", "config"].includes(namespace.id)) continue;
      expect(namespace.generationKey).toContain(`{${tag}}`);
      expect(resolveRedisNamespaceForRawKey(namespace.generationKey!)).toBeNull();
    }
  });

  it("registers every namespace ID with a unique non-overlapping prefix", () => {
    expect(REDIS_NAMESPACES.map((spec) => spec.id).sort()).toEqual([...REDIS_NAMESPACE_IDS].sort());
    expect(Object.keys(REDIS_KEY_PREFIXES).sort()).toEqual([...REDIS_NAMESPACE_IDS].sort());
    expect(REDIS_NAMESPACE_IDS).not.toContain("auth");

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
    expect(resolveRedisNamespaceForRawKey("{authz}:user:u1")?.id).toBe("authz");
    expect(resolveRedisNamespaceForRawKey("{dict}:type:sys_status")?.id).toBe("dict");
    expect(resolveRedisNamespaceForRawKey("{config}:key:site.name")?.id).toBe("config");
    expect(resolveRedisNamespaceForRawKey("{rl}:general:ip:127.0.0.1")?.id).toBe("rateLimit");
    expect(resolveRedisNamespaceForRawKey("{idemp}:abc123")?.id).toBe("idempotency");
    expect(resolveRedisNamespaceForRawKey("ba:retired-session-cache")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("{bull}:scheduled-jobs:meta")?.id).toBe("bull");

    expect(resolveRedisNamespaceForRawKey("ba:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("{bull}:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("{authz}:user:")).toBeNull();
    expect(resolveRedisNamespaceForRawKey("uncontrolled:secret")).toBeNull();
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
      "{idemp}:fp1",
    );
    expect(result.redacted).toBe(true);
    expect(result.preview).not.toContain("Password123!");
    expect(result.preview).toContain(REDACTED_VALUE);

    const nonJsonBody = idemp.redactPreview(
      JSON.stringify({ state: "completed", body: "plain-text-response" }),
      "{idemp}:fp2",
    );
    expect(nonJsonBody.redacted).toBe(true);
    expect(nonJsonBody.preview).not.toContain("plain-text-response");
  });

  it("redacts sensitive config keys while passing through non-sensitive config entries", () => {
    const config = getRedisNamespace("config")!;
    const secretConfig = config.redactPreview(
      JSON.stringify({ configKey: "smtp.api_secret", configValue: "top-secret-val" }),
      "{config}:key:smtp.api_secret",
    );
    expect(secretConfig.redacted).toBe(true);
    expect(secretConfig.preview).not.toContain("top-secret-val");
    expect(secretConfig.preview).toContain(REDACTED_VALUE);

    const publicConfig = config.redactPreview(
      JSON.stringify({ configKey: "site.title", configValue: "Tenson" }),
      "{config}:key:site.title",
    );
    expect(publicConfig.redacted).toBe(false);
    expect(publicConfig.preview).toContain("Tenson");

    const policy = { configKey: "sys.user.initPasswordMinLength", configValue: "12" };
    const preview = config.redactPreview(JSON.stringify(policy), config.prefix + policy.configKey);
    expect(JSON.parse(preview.preview)).toEqual(policy);
  });

  it("marks bull namespace as read-only while keeping cache namespaces writable", () => {
    const bull = getRedisNamespace("bull");
    expect(bull).toBeDefined();
    expect(bull?.prefix).toBe("{bull}:");
    expect(bull?.readOnly).toBe(true);

    const dict = getRedisNamespace("dict");
    expect(dict?.readOnly).toBe(false);
  });
});
