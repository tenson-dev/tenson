import type { Redis } from "ioredis";
import { describe, expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/observability";
import { createRedisJsonCache } from "../../../src/lib/redis";
import type { GenerationCommands } from "../../../src/lib/redis-cache-generation";
import { REDIS_CACHE_NAMESPACES } from "../../../src/lib/redis-namespaces";

function createInMemoryRedisStub() {
  const store = new Map<string, { value: string; ttl: number }>();
  const delBatches: string[][] = [];

  const stub = {
    get: vi.fn(async (key: string) => store.get(key)?.value ?? null),
    set: vi.fn(async (key: string, value: string, _mode: string, ttl: number) => {
      store.set(key, { value, ttl });
      return "OK";
    }),
    del: vi.fn(async (...keys: string[]) => {
      delBatches.push(keys);
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count += 1;
      }
      return count;
    }),
    scan: vi.fn(async (_cursor: string, _match: string, pattern: string) => {
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      const matched = Array.from(store.keys()).filter((k) => k.startsWith(prefix));
      return ["0", matched] as [string, string[]];
    }),
    unlink: vi.fn(async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count += 1;
      }
      return count;
    }),
  };

  return { store, delBatches, redis: stub as unknown as Redis, mocks: stub };
}

describe("createRedisJsonCache", () => {
  it("rejects empty or glob-containing prefixes and invalid defaultTtlSeconds at creation time", () => {
    const { redis } = createInMemoryRedisStub();
    const isString = (v: unknown): v is string => typeof v === "string";

    expect(() =>
      createRedisJsonCache({ redis, prefix: "", defaultTtlSeconds: 60, isValid: isString }),
    ).toThrow(/prefix/);
    expect(() =>
      createRedisJsonCache({ redis, prefix: "dict:*", defaultTtlSeconds: 60, isValid: isString }),
    ).toThrow(/prefix/);
    expect(() =>
      createRedisJsonCache({ redis, prefix: "dict:", defaultTtlSeconds: 0, isValid: isString }),
    ).toThrow(/defaultTtlSeconds/);
  });

  it("caches valid values, self-heals corrupt/invalid JSON, and respects cache:false + TTL overrides", async () => {
    const { store, redis } = createInMemoryRedisStub();
    const cache = createRedisJsonCache<{ name: string }>({
      redis,
      prefix: "item:",
      defaultTtlSeconds: 3600,
      normalizeId: (id) => id.trim().toLowerCase(),
      isValid: (v): v is { name: string } =>
        typeof v === "object" && v !== null && typeof (v as { name?: unknown }).name === "string",
    });

    // 1. Cache miss -> populates Redis
    let loaderCalls = 0;
    const first = await cache.getOrLoad(" Alpha ", async () => {
      loaderCalls += 1;
      return { value: { name: "Alpha" } };
    });
    expect(first).toEqual({ name: "Alpha" });
    expect(loaderCalls).toBe(1);
    expect(store.get("item:alpha")?.ttl).toBe(3600);

    // 2. Cache hit -> loader skipped
    const second = await cache.getOrLoad("alpha", async () => {
      loaderCalls += 1;
      return { value: { name: "Changed" } };
    });
    expect(second).toEqual({ name: "Alpha" });
    expect(loaderCalls).toBe(1);

    // 3. Corrupt JSON self-heals with custom TTL
    store.set("item:alpha", { value: "{corrupt-json", ttl: 60 });
    const healed = await cache.getOrLoad("alpha", async () => {
      loaderCalls += 1;
      return { value: { name: "Healed" }, ttlSeconds: 300 };
    });
    expect(healed).toEqual({ name: "Healed" });
    expect(loaderCalls).toBe(2);
    expect(store.get("item:alpha")?.ttl).toBe(300);

    // 4. Structurally invalid JSON self-heals
    store.set("item:alpha", { value: JSON.stringify({ wrong: 123 }), ttl: 60 });
    const structurallyHealed = await cache.getOrLoad("alpha", async () => {
      loaderCalls += 1;
      return { value: { name: "Restored" } };
    });
    expect(structurallyHealed).toEqual({ name: "Restored" });
    expect(loaderCalls).toBe(3);

    // 5. cache: false skips Redis write (prevents unknown-key pollution)
    const uncached = await cache.getOrLoad("unknown", async () => ({
      value: { name: "Missing" },
      cache: false,
    }));
    expect(uncached).toEqual({ name: "Missing" });
    expect(store.has("item:unknown")).toBe(false);
  });

  it("ignores a previous flush generation before SCAN reaches the key but keeps unrelated entries after a write", async () => {
    const { redis } = createInMemoryRedisStub();
    const raw = JSON.stringify({ generation: "1", value: "cached" });
    const readJsonCacheGeneration = vi
      .fn<GenerationCommands["readJsonCacheGeneration"]>()
      .mockResolvedValueOnce([raw, "3", "1"])
      .mockResolvedValueOnce([raw, "4", "1"])
      .mockResolvedValueOnce([raw, "4", "2"]);
    const cache = createRedisJsonCache<string>({
      ...REDIS_CACHE_NAMESPACES.dict,
      redis: Object.assign(redis, { readJsonCacheGeneration }),
      defaultTtlSeconds: 60,
      isValid: (value): value is string => typeof value === "string",
    });

    expect(await cache.get("status")).toBe("cached");
    expect(await cache.get("status")).toBe("cached");
    expect(await cache.get("status")).toBeNull();
  });

  it("degrades gracefully to loader on transient Redis read/write errors when failOpenOnRead=true", async () => {
    const { redis, mocks } = createInMemoryRedisStub();
    const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    mocks.get.mockRejectedValueOnce(new Error("ECONNRESET"));
    mocks.set.mockRejectedValueOnce(new Error("READONLY"));

    const cache = createRedisJsonCache<string>({
      redis,
      prefix: "cfg:",
      defaultTtlSeconds: 60,
      isValid: (v): v is string => typeof v === "string",
    });

    const value = await cache.getOrLoad("site.title", async () => ({ value: "TanStack Admin" }));
    expect(value).toBe("TanStack Admin");
    expect(errorSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it("deduplicates and chunks invalidations in batches of 500 and flushes prefix safely", async () => {
    const { store, delBatches, redis } = createInMemoryRedisStub();
    const cache = createRedisJsonCache<number>({
      redis,
      prefix: "batch:",
      defaultTtlSeconds: 60,
      isValid: (v): v is number => typeof v === "number",
    });

    const ids: string[] = [];
    for (let i = 0; i < 650; i += 1) {
      const id = `k-${i}`;
      ids.push(id);
      store.set(`batch:${id}`, { value: String(i), ttl: 60 });
    }
    // Add duplicates and blanks
    ids.push("k-0", "k-1", "");

    const deleted = await cache.invalidate(...ids);
    expect(deleted).toBe(650);
    expect(delBatches.map((batch) => batch.length)).toEqual([500, 150]);

    store.set("batch:one", { value: "1", ttl: 60 });
    store.set("other:two", { value: "2", ttl: 60 });
    expect(await cache.flushPrefix()).toBe(1);
    expect(store.has("batch:one")).toBe(false);
    expect(store.has("other:two")).toBe(true);
  });
});
