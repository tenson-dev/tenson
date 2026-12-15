import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

async function allocateFreePort(): Promise<number> {
  await using server = createServer();
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

describe("apps/admin standalone production SSR server (server.mjs)", () => {
  it("boots built TanStack Start dist/server/server.js when production artifacts exist", async () => {
    const adminDir = resolve(import.meta.dirname, "../..");
    const serverEntry = resolve(adminDir, "dist/server/server.js");
    expect(
      existsSync(serverEntry),
      "缺少 dist/server/server.js，请先运行 pnpm --filter admin build",
    ).toBe(true);

    const port = await allocateFreePort();
    const closedApiPort = await allocateFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const child = spawn(
      process.execPath,
      ["--conditions=production", resolve(adminDir, "server.mjs")],
      {
        cwd: adminDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "production",
          SHUTDOWN_DRAIN_DELAY_MS: "800",
          PORT: String(port),
          HOST: "127.0.0.1",
          API_INTERNAL_URL: `http://127.0.0.1:${closedApiPort}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    try {
      const deadline = Date.now() + 10_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`server.mjs exited early (${child.exitCode}): ${stderr}\n${stdout}`);
        }
        try {
          const res = await fetch(`${baseUrl}/healthz`, { headers: { connection: "close" } });
          if (res.status === 200) {
            ready = true;
            break;
          }
        } catch {
          // Wait for listener
        }
        await delay(100);
      }
      expect(ready).toBe(true);

      const loginRes = await fetch(`${baseUrl}/login`, { headers: { connection: "close" } });
      expect(loginRes.status).toBe(200);
      expect(await loginRes.text()).toContain("TanStack Admin");

      const assetsDir = resolve(adminDir, "dist/client/assets");
      const files = readdirSync(assetsDir);
      const mapFile = files.find((f) => f.endsWith(".map"));
      if (mapFile) {
        const mapRes = await fetch(`${baseUrl}/assets/${mapFile}`, {
          headers: { connection: "close" },
        });
        expect(mapRes.status).toBe(404);
      }

      const exitPromise = new Promise<number | null>((resolveExit, reject) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("server.mjs did not exit cleanly on SIGTERM"));
        }, 5_000);
        timer.unref?.();
        child.once("exit", (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
      });

      child.kill("SIGTERM");
      await expect
        .poll(
          async () => {
            const res = await fetch(`${baseUrl}/healthz`, { headers: { connection: "close" } });
            await res.arrayBuffer();
            return res.status;
          },
          { timeout: 600, interval: 40 },
        )
        .toBe(503);
      expect((await fetch(`${baseUrl}/livez`, { headers: { connection: "close" } })).status).toBe(
        200,
      );
      expect(await exitPromise).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 20_000);
});
