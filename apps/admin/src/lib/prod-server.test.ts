import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

async function allocateFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port")));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolvePort(port);
      });
    });
  });
}

describe("apps/admin standalone production SSR server (server.mjs)", () => {
  it("serves /healthz, SSR /login, static assets, blocks .map files, and exits 0 on SIGTERM", async () => {
    const adminDir = resolve(import.meta.dirname, "../..");
    const serverEntry = resolve(adminDir, "dist/server/server.js");
    if (!existsSync(serverEntry)) {
      return;
    }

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
          const res = await fetch(`${baseUrl}/healthz`);
          if (res.status === 200) {
            ready = true;
            break;
          }
        } catch {
          // Wait for listener
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(ready).toBe(true);

      const healthRes = await fetch(`${baseUrl}/healthz`, { headers: { connection: "close" } });
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as { status: string };
      expect(healthBody.status).toBe("ok");

      const loginRes = await fetch(`${baseUrl}/login`, { headers: { connection: "close" } });
      expect(loginRes.status).toBe(200);
      const loginHtml = await loginRes.text();
      expect(loginHtml).toContain("TanStack Admin");

      const assetsDir = resolve(adminDir, "dist/client/assets");
      const files = readdirSync(assetsDir);
      const cssFile = files.find((f) => f.endsWith(".css"));
      if (cssFile) {
        const assetRes = await fetch(`${baseUrl}/assets/${cssFile}`, {
          headers: { connection: "close" },
        });
        expect(assetRes.status).toBe(200);
        expect(assetRes.headers.get("cache-control")).toContain("immutable");
        const cssBody = await assetRes.text();
        expect(cssBody.length).toBeGreaterThan(0);
      }

      const mapFile = files.find((f) => f.endsWith(".map"));
      if (mapFile) {
        const mapRes = await fetch(`${baseUrl}/assets/${mapFile}`, {
          headers: { connection: "close" },
        });
        expect(mapRes.status).toBe(404);
        await mapRes.text();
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
      expect(await exitPromise).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 20_000);
});
