import { setTimeout as delay } from "node:timers/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { serverMonitorResponseSchema } from "../../../src/modules/monitor/server/schema";
import {
  createServerMonitorService,
  normalizeDiskTelemetry,
} from "../../../src/modules/monitor/server/service";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";

describe("Spec 06-04 — Server Monitor telemetry, throttling & RBAC", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("enforces monitor:server:view RBAC, returns valid OpenAPI telemetry, and serves short-window cached snapshots", async () => {
    const admin = await harness.signIn("admin", "Admin123!");

    const createUserRes = await admin.json("/api/users", "POST", {
      username: "server_no_perm",
      name: "No Server Perm",
      email: "server-no-perm@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(createUserRes.status).toBe(201);
    const regularUser = await harness.signIn("server_no_perm", "Password123!");

    // 1. Unauthorized User gets 403; unauthenticated gets 401
    expect((await harness.app.request("/api/monitor/server")).status).toBe(401);
    expect((await regularUser.request("/api/monitor/server")).status).toBe(403);

    // 2. Super Admin receives complete schema-compliant telemetry
    const firstRes = await admin.request("/api/monitor/server");
    expect(firstRes.status).toBe(200);
    const firstBody = serverMonitorResponseSchema.parse(await firstRes.json());
    expect(firstBody.cached).toBe(false);
    expect(firstBody.cpu.cores).toBeGreaterThanOrEqual(1);
    expect(firstBody.memory.totalBytes).toBeGreaterThan(0);
    expect(firstBody.nodeProcess.pid).toBe(process.pid);
    expect(firstBody.nodeProcess.version).toBe(process.version);

    // 3. Immediate follow-up request hits the short-window in-memory throttle cache
    const secondRes = await admin.request("/api/monitor/server");
    expect(secondRes.status).toBe(200);
    const secondBody = serverMonitorResponseSchema.parse(await secondRes.json());
    expect(secondBody.cached).toBe(true);
    expect(secondBody.collectedAt).toBe(firstBody.collectedAt);
  });

  it("deduplicates concurrent telemetry calls via single-flight and refreshes after TTL expiry", async () => {
    let clock = 1_000;
    let collectCalls = 0;

    const service = createServerMonitorService({
      throttleTtlMs: 3_000,
      now: () => clock,
      collector: async () => {
        collectCalls += 1;
        await delay(25);
        return {
          collectedAt: new Date(clock).toISOString(),
          host: {
            hostname: "node-1",
            platform: "linux",
            distro: "Alpine",
            release: "6.8",
            arch: "x64",
            uptimeSeconds: 100,
          },
          cpu: {
            manufacturer: "Test",
            brand: "Virtual CPU",
            cores: 4,
            physicalCores: 4,
            speedGhz: 2.5,
            usagePercent: 12.5,
            userPercent: 10,
            systemPercent: 2.5,
            loadAvg: [0.5, 0.4, 0.3],
          },
          memory: {
            totalBytes: 1_000,
            usedBytes: 400,
            freeBytes: 600,
            availableBytes: 600,
            usagePercent: 40,
          },
          disks: [],
          nodeProcess: {
            version: "v22.0.0",
            pid: 123,
            uptimeSeconds: 50,
            rssBytes: 200,
            heapTotalBytes: 100,
            heapUsedBytes: 50,
            heapUsagePercent: 50,
            externalBytes: 10,
            arrayBuffersBytes: 5,
          },
        };
      },
    });

    // Three concurrent calls share a single collector invocation
    const [a, b, c] = await Promise.all([
      service.getSnapshot(),
      service.getSnapshot(),
      service.getSnapshot(),
    ]);
    expect(collectCalls).toBe(1);
    expect(a.collectedAt).toBe(b.collectedAt);
    expect(b.collectedAt).toBe(c.collectedAt);

    // Within TTL -> cached hit
    clock += 2_000;
    const cached = await service.getSnapshot();
    expect(cached.cached).toBe(true);
    expect(collectCalls).toBe(1);

    // Past TTL -> fresh sample
    clock += 2_000;
    const refreshed = await service.getSnapshot();
    expect(refreshed.cached).toBe(false);
    expect(collectCalls).toBe(2);
  });

  it("deduplicates repeated disk mount points and filters zero-size filesystems", () => {
    const disks = normalizeDiskTelemetry([
      {
        fs: "/dev/disk1",
        type: "apfs",
        size: 1000,
        used: 400,
        available: 600,
        use: 40,
        mount: "/",
        rw: true,
      },
      {
        fs: "/dev/disk1-dup",
        type: "apfs",
        size: 1000,
        used: 900,
        available: 100,
        use: 90,
        mount: "/",
        rw: true,
      },
      {
        fs: "tmpfs",
        type: "tmpfs",
        size: 0,
        used: 0,
        available: 0,
        use: 0,
        mount: "/tmp",
        rw: true,
      },
      {
        fs: "/dev/disk2",
        type: "ext4",
        size: 2000,
        used: 500,
        available: 1500,
        use: Number.NaN,
        mount: "/data",
        rw: true,
      },
    ]);

    expect(disks).toEqual([
      {
        mount: "/",
        fs: "/dev/disk1",
        type: "apfs",
        sizeBytes: 1000,
        usedBytes: 400,
        availableBytes: 600,
        usagePercent: 40,
      },
      {
        mount: "/data",
        fs: "/dev/disk2",
        type: "ext4",
        sizeBytes: 2000,
        usedBytes: 500,
        availableBytes: 1500,
        usagePercent: 25,
      },
    ]);
  });
});
