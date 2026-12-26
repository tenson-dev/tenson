import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startApiProcess } from "../../../src/lib/runtime/process-host";
import { serverMonitorResponseSchema } from "../../../src/modules/monitor/server/schema";
import { normalizeDiskTelemetry } from "../../../src/modules/monitor/server/service";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_FIELD_ENCRYPTION_KEY,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";

async function availablePort() {
  await using listener = createServer();
  await once(listener.listen(0, "127.0.0.1"), "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

describe("Server Monitor across API and Worker replicas", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("applies Session and Permission checks and returns the same active nodes across API replicas", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    const created = await admin.json("/api/users", "POST", {
      username: "server_no_perm",
      name: "No Server Perm",
      email: "server-no-perm@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(created.status).toBe(201);
    const regular = await harness.signIn("server_no_perm", "Password123!");

    const rawEnv = {
      PATH: process.env.PATH,
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: harness.databaseUrl,
      REDIS_URL: harness.redisUri,
      AUTH_SECRET: TEST_SECRET,
      FIELD_ENCRYPTION_KEY: TEST_FIELD_ENCRYPTION_KEY,
      APP_URL: "http://localhost:3000",
      CAPTCHA_PROVIDER: "none",
      ENABLE_EMBEDDED_WORKERS: "false",
      SHUTDOWN_DRAIN_DELAY_MS: "1000",
      S3_ENDPOINT: "http://127.0.0.1:1",
      S3_REGION: "us-east-1",
      S3_BUCKET: "test-uploads",
      S3_ACCESS_KEY: "fixture",
      S3_SECRET_KEY: "fixture-secret",
    };
    const processes: Awaited<ReturnType<typeof startApiProcess>>[] = [];
    async function startApi() {
      const ready = Promise.withResolvers<{ url: string }>();
      processes.push(
        await startApiProcess({
          rawEnv: { ...rawEnv, API_HOST: "127.0.0.1", API_PORT: String(await availablePort()) },
          exit: () => {},
          onReady: ready.resolve,
        }),
      );
      return (await ready.promise).url;
    }

    const child = spawn(process.execPath, ["--import", "tsx", "src/worker.ts"], {
      cwd: resolve(import.meta.dirname, "../../.."),
      env: rawEnv,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const childExit = once(child, "exit");

    try {
      const firstUrl = await startApi();
      const secondUrl = await startApi();
      const path = "/api/monitor/server";
      async function readNodes(base: string) {
        const res = await fetch(base + path, { headers: admin.headers });
        expect(res.status).toBe(200);
        return serverMonitorResponseSchema.parse(await res.json()).nodes;
      }

      expect((await fetch(firstUrl + path)).status).toBe(401);
      expect((await fetch(secondUrl + path, { headers: regular.headers })).status).toBe(403);

      // Both replicas share the 300 requests/minute limit, even during slow Worker startup.
      const monitorIntervalMs = 250;
      await waitForCondition(
        async () => {
          if (child.exitCode !== null || child.signalCode !== null) throw new Error(stderr);
          return (await readNodes(firstUrl)).length === 3;
        },
        12_000,
        monitorIntervalMs,
      );
      const nodes = await readNodes(firstUrl);
      expect(nodes.map(({ role }) => role)).toEqual(["api", "api", "worker"]);
      expect(new Set(nodes.map(({ id }) => id)).size).toBe(3);
      expect(nodes.every((node) => node.state === "running" && node.memory.totalBytes > 0)).toBe(
        true,
      );
      expect((await readNodes(secondUrl)).map(({ id }) => id)).toEqual(nodes.map(({ id }) => id));

      const stopping = processes[0]!.shutdown();
      await waitForCondition(
        async () => (await readNodes(secondUrl)).some((node) => node.state === "draining"),
        3_000,
        monitorIntervalMs,
      );
      await stopping;
      expect((await readNodes(secondUrl)).map(({ role }) => role)).toEqual(["api", "worker"]);

      // An abrupt Worker exit leaves no deregistration write. Redis expiry removes it.
      child.kill("SIGKILL");
      await childExit;
      await expect
        .poll(async () => (await readNodes(secondUrl)).map(({ role }) => role), {
          timeout: 35_000,
          interval: 500,
        })
        .toEqual(["api"]);
      expect((await readNodes(secondUrl)).map(({ role }) => role)).toEqual(["api"]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await childExit;
      await Promise.all(
        processes.map(async (process) => {
          await process.shutdown();
          process.uninstall();
        }),
      );
    }
  }, 60_000);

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
