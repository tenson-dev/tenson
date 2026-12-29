import {
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  S3Client,
} from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";

import { scanStorage } from "../../../src/modules/monitor/diagnostics/scan";
import { probeHealth } from "../../../src/modules/monitor/diagnostics/snapshot";
import { StoragePrefixRegistry } from "../../../src/modules/storage/governance/prefix-registry";
import {
  createS3ObjectStorageClient,
  type ObjectStorageClient,
} from "../../../src/modules/storage/transport/s3";
import { createInMemoryObjectStorageClient } from "../../support/in-memory-object-storage";

const now = new Date("2026-04-02T00:00:00Z");
const old = new Date("2026-04-01T00:00:00Z");
const signal = new AbortController().signal;

describe("Read-only storage inspection", () => {
  it("uses ListObjectsV2 with an opaque cursor, page limit and abort signal", async () => {
    const storage = createS3ObjectStorageClient({
      bucket: "fixture",
      endpoint: "http://localhost",
      region: "us-east-1",
      accessKey: "test",
      secretKey: "test",
      forcePathStyle: true,
    });
    const client: {
      send: (
        command: ListObjectsV2Command,
        options: { abortSignal: AbortSignal },
      ) => Promise<ListObjectsV2CommandOutput>;
    } = S3Client.prototype;
    const send = vi.spyOn(client, "send").mockResolvedValue({
      $metadata: {},
      IsTruncated: true,
      NextContinuationToken: "next",
      Contents: [{ Key: "standalone/a", Size: 12, LastModified: old }],
    });
    try {
      expect(await storage.listObjects({ continuationToken: "prev", maxKeys: 5, signal })).toEqual({
        objects: [{ key: "standalone/a", sizeBytes: 12, lastModified: old }],
        nextToken: "next",
      });
      expect(send).toHaveBeenCalledWith(expect.any(ListObjectsV2Command), { abortSignal: signal });
      expect(send.mock.calls[0]![0].input).toEqual({
        Bucket: "fixture",
        MaxKeys: 5,
        ContinuationToken: "prev",
      });
      send.mockResolvedValueOnce({ $metadata: {}, IsTruncated: true });
      await expect(storage.listObjects({ maxKeys: 5 })).rejects.toThrow("continuation token");
    } finally {
      send.mockRestore();
      storage.close();
    }
  });

  it("paginates stored metadata without reading object bodies", async () => {
    const storage = createInMemoryObjectStorageClient({ now: () => old });
    for (const key of ["b", "a", "c"])
      await storage.putObject({ key, body: "字", contentType: "text/plain" });
    const first = await storage.listObjects({ maxKeys: 2 });
    expect(first.objects.map((o) => o.key)).toEqual(["a", "b"]);
    const last = await storage.listObjects({ maxKeys: 2, continuationToken: first.nextToken });
    expect(last.objects).toEqual([{ key: "c", sizeBytes: 3, lastModified: old }]);
    expect(last.nextToken).toBeUndefined();
  });

  it("batches owners, prioritizes retained archives and applies grace only to unowned managed keys", async () => {
    const registry = new StoragePrefixRegistry("custom/history/");
    const owners = vi.fn(async () => new Set(["custom/owned"]));
    registry.register({ prefix: "custom/", owners });
    registry.register({ prefix: "custom/keep/", owners: "retained" });
    const objects = [
      "custom/owned",
      "custom/inflight",
      "custom/expired",
      "custom/history/a",
      "custom/keep/1",
      "external/1",
    ].map((key, i) => ({
      key,
      sizeBytes: i + 1,
      lastModified: i === 2 ? old : new Date(old.getTime() + 1),
    }));
    const result = await scanStorage({ listObjects: async () => ({ objects }) }, registry, now);
    expect(owners).toHaveBeenCalledExactlyOnceWith([
      "custom/owned",
      "custom/inflight",
      "custom/expired",
    ]);
    expect(result).toEqual({
      truncated: false,
      summary: {
        managed: { count: 1, bytes: 1 },
        grace_period: { count: 1, bytes: 2 },
        orphan: { count: 1, bytes: 3 },
        retained: { count: 2, bytes: 9 },
        unmanaged: { count: 1, bytes: 6 },
      },
      orphanSample: [{ key: "custom/expired", sizeBytes: 3, lastModified: old.toISOString() }],
    });
  });

  it("stops at 50,000 and keeps only the first 1,000 orphan keys in bucket order", async () => {
    const registry = new StoragePrefixRegistry();
    registry.register({ prefix: "data/", owners: async () => new Set() });
    const listObjects = vi.fn<ObjectStorageClient["listObjects"]>(
      async ({ continuationToken, maxKeys }) => {
        const offset = Number(continuationToken ?? 0);
        return {
          objects: Array.from({ length: maxKeys }, (_, i) => ({
            key: "data/" + (offset + i),
            sizeBytes: 2,
            lastModified: old,
          })),
          nextToken: String(offset + maxKeys),
        };
      },
    );
    const result = await scanStorage({ listObjects }, registry, now);
    expect(listObjects).toHaveBeenCalledTimes(50);
    expect(result.truncated).toBe(true);
    expect(result.summary.orphan).toEqual({ count: 50_000, bytes: 100_000 });
    expect(result.orphanSample.map((item) => item.key)).toEqual(
      Array.from({ length: 1000 }, (_, i) => "data/" + i),
    );
  });

  it("reports truncated=false when a bucket contains exactly 50,000 objects and no nextToken", async () => {
    const registry = new StoragePrefixRegistry();
    registry.register({ prefix: "exact/", owners: async () => new Set() });
    const listObjects = vi.fn<ObjectStorageClient["listObjects"]>(
      async ({ continuationToken, maxKeys }) => {
        const offset = Number(continuationToken ?? 0);
        const remaining = 50_000 - offset;
        const count = Math.min(maxKeys, remaining);
        const nextOffset = offset + count;
        return {
          objects: Array.from({ length: count }, (_, i) => ({
            key: "exact/" + (offset + i),
            sizeBytes: 1,
            lastModified: old,
          })),
          nextToken: nextOffset < 50_000 ? String(nextOffset) : undefined,
        };
      },
    );
    const result = await scanStorage({ listObjects }, registry, now);
    expect(listObjects).toHaveBeenCalledTimes(50);
    expect(result.truncated).toBe(false);
    expect(result.summary.orphan).toEqual({ count: 50_000, bytes: 50_000 });
  });
});

it("bounds probes and never exposes raw dependency errors", async () => {
  expect(await probeHealth()).toEqual({ status: "not_configured", latencyMs: null });
  expect(await probeHealth(async () => {})).toEqual({
    status: "ok",
    latencyMs: expect.any(Number),
  });
  expect(
    await probeHealth(async () => {
      throw new Error("secret endpoint");
    }),
  ).toEqual({ status: "error", latencyMs: expect.any(Number) });
  vi.useFakeTimers();
  try {
    const aborted = vi.fn();
    const result = probeHealth(
      (signal) => new Promise<void>(() => signal.addEventListener("abort", aborted)),
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(aborted).toHaveBeenCalledOnce();
    expect(await result).toMatchObject({ status: "error" });
  } finally {
    vi.useRealTimers();
  }
});
