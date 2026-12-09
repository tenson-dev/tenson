import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createAdminProdServer } from "../../server.mjs";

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
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempStaticFixture() {
    const root = mkdtempSync(join(tmpdir(), "admin-prod-server-"));
    tempDirs.push(root);
    const clientDir = join(root, "client");
    const assetsDir = join(clientDir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(join(assetsDir, "app.css"), "body { color: #111; }");
    writeFileSync(join(assetsDir, "app.js.map"), '{"version":3,"sources":["secret.ts"]}');
    writeFileSync(join(clientDir, "favicon.ico"), "ico-bytes");
    writeFileSync(join(root, "secret.txt"), "OUTSIDE_CLIENT_ROOT");
    return { root, clientDir };
  }

  it("enforces static asset caching, blocks .map probes, traversal, null bytes, and malformed URIs", async () => {
    const { clientDir } = createTempStaticFixture();
    const signalTarget = new EventEmitter();
    const exitCodes: number[] = [];

    const prodServer = createAdminProdServer({
      clientDistDir: clientDir,
      host: "127.0.0.1",
      port: 0,
      signalTarget,
      exit: (code) => exitCodes.push(code),
      quiet: true,
      fetchHandler: (req) =>
        new Response(`SSR:${new URL(req.url).pathname}`, {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
    });

    const { port } = await prodServer.listen();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Hashed asset -> immutable cache
      const cssRes = await fetch(`${baseUrl}/assets/app.css`, { headers: { connection: "close" } });
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get("content-type")).toContain("text/css");
      expect(cssRes.headers.get("cache-control")).toContain("immutable");
      expect(await cssRes.text()).toContain("body");

      // HEAD request returns headers with empty body
      const headRes = await fetch(`${baseUrl}/favicon.ico`, {
        method: "HEAD",
        headers: { connection: "close" },
      });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("cache-control")).toBe("public, max-age=300");
      expect(await headRes.text()).toBe("");

      // Hidden SourceMaps are blocked with 404 (raw & encoded)
      const mapRes = await fetch(`${baseUrl}/assets/app.js.map`, {
        headers: { connection: "close" },
      });
      expect(mapRes.status).toBe(404);
      expect(await mapRes.text()).toBe("Not Found");

      const encodedMapRes = await fetch(`${baseUrl}/assets/app.js%2emap`, {
        headers: { connection: "close" },
      });
      expect(encodedMapRes.status).toBe(404);

      // Traversal outside clientDistDir never reads sibling secret.txt
      const traversalRes = await fetch(`${baseUrl}/%2e%2e/secret.txt`, {
        headers: { connection: "close" },
      });
      const traversalBody = await traversalRes.text();
      expect(traversalBody).not.toContain("OUTSIDE_CLIENT_ROOT");

      // Null byte & malformed percent-encoding fail safely with 400
      const nullByteRes = await fetch(`${baseUrl}/assets/app.css%00.png`, {
        headers: { connection: "close" },
      });
      expect(nullByteRes.status).toBe(400);

      const badEncodingRes = await fetch(`${baseUrl}/%E0%A4%A`, {
        headers: { connection: "close" },
      });
      expect(badEncodingRes.status).toBe(400);
    } finally {
      await prodServer.shutdown("SIGTERM");
      prodServer.uninstallSignals();
    }
    expect(exitCodes).toEqual([0]);
  });

  it("bridges X-Forwarded-Proto, POST bodies, multiple Set-Cookie headers, and contains SSR 500 errors", async () => {
    const { clientDir } = createTempStaticFixture();
    const signalTarget = new EventEmitter();

    const prodServer = createAdminProdServer({
      clientDistDir: clientDir,
      host: "127.0.0.1",
      port: 0,
      signalTarget,
      exit: () => {},
      quiet: true,
      fetchHandler: async (req) => {
        const url = new URL(req.url);
        if (url.pathname === "/crash") {
          throw new Error("Simulated SSR crash");
        }
        const body = req.method === "POST" ? await req.text() : "";
        const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
        headers.append("set-cookie", "a=1; Path=/; HttpOnly");
        headers.append("set-cookie", "b=2; Path=/; SameSite=Lax");
        return new Response(JSON.stringify({ protocol: url.protocol, method: req.method, body }), {
          status: 201,
          headers,
        });
      },
    });

    const { port } = await prodServer.listen();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const postRes = await fetch(`${baseUrl}/submit`, {
        method: "POST",
        headers: {
          "x-forwarded-proto": "https, http",
          "content-type": "text/plain",
          connection: "close",
        },
        body: "hello-ssr",
      });
      expect(postRes.status).toBe(201);
      expect(postRes.headers.getSetCookie()).toEqual([
        "a=1; Path=/; HttpOnly",
        "b=2; Path=/; SameSite=Lax",
      ]);
      expect(await postRes.json()).toEqual({
        protocol: "https:",
        method: "POST",
        body: "hello-ssr",
      });

      const crashRes = await fetch(`${baseUrl}/crash`, { headers: { connection: "close" } });
      expect(crashRes.status).toBe(500);
      expect(await crashRes.text()).toBe("Internal Server Error");
    } finally {
      await prodServer.shutdown("SIGTERM");
      prodServer.uninstallSignals();
    }
  });

  it("switches /healthz to 503 draining while an in-flight SSR request completes, then exits 0", async () => {
    const { clientDir } = createTempStaticFixture();
    const signalTarget = new EventEmitter();
    const exitCodes: number[] = [];
    const inFlightEntered = Promise.withResolvers<void>();
    const releaseInFlight = Promise.withResolvers<void>();

    const prodServer = createAdminProdServer({
      clientDistDir: clientDir,
      host: "127.0.0.1",
      port: 0,
      drainDelayMs: 80,
      shutdownTimeoutMs: 5_000,
      signalTarget,
      exit: (code) => exitCodes.push(code),
      quiet: true,
      fetchHandler: async (req) => {
        if (new URL(req.url).pathname === "/slow-ssr") {
          inFlightEntered.resolve();
          await releaseInFlight.promise;
          return new Response("SSR-COMPLETED", { status: 200 });
        }
        return new Response("ok", { status: 200 });
      },
    });

    const { port } = await prodServer.listen();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const okHealth = await fetch(`${baseUrl}/healthz`, { headers: { connection: "close" } });
      expect(okHealth.status).toBe(200);
      expect(((await okHealth.json()) as { status: string }).status).toBe("ok");

      // Start an in-flight SSR request, then trigger SIGTERM while it is still active.
      const slowFetchPromise = fetch(`${baseUrl}/slow-ssr`, { headers: { connection: "close" } });
      await inFlightEntered.promise;

      const shutdownPromise = prodServer.shutdown("SIGTERM");
      expect(prodServer.isDraining()).toBe(true);
      expect(exitCodes).toEqual([]);

      const drainingHealth = await fetch(`${baseUrl}/healthz`, {
        headers: { connection: "close" },
      });
      expect(drainingHealth.status).toBe(503);
      expect(((await drainingHealth.json()) as { status: string }).status).toBe("draining");

      // Release the in-flight SSR request -> response succeeds and server exits cleanly with 0.
      releaseInFlight.resolve();
      const slowRes = await slowFetchPromise;
      expect(slowRes.status).toBe(200);
      expect(await slowRes.text()).toBe("SSR-COMPLETED");

      const exitCode = await shutdownPromise;
      expect(exitCode).toBe(0);
      expect(exitCodes).toEqual([0]);
    } finally {
      releaseInFlight.resolve();
      prodServer.uninstallSignals();
    }
  });

  it("forces exit code 1 when an in-flight request exceeds shutdownTimeoutMs", async () => {
    const { clientDir } = createTempStaticFixture();
    const signalTarget = new EventEmitter();
    const exitCodes: number[] = [];
    const entered = Promise.withResolvers<void>();

    const prodServer = createAdminProdServer({
      clientDistDir: clientDir,
      host: "127.0.0.1",
      port: 0,
      shutdownTimeoutMs: 60,
      signalTarget,
      exit: (code) => exitCodes.push(code),
      quiet: true,
      fetchHandler: async () => {
        entered.resolve();
        await new Promise(() => {});
        return new Response("never");
      },
    });

    const { port } = await prodServer.listen();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const hungRequest = fetch(`${baseUrl}/hung`, { headers: { connection: "close" } }).catch(
        () => null,
      );
      await entered.promise;

      const exitCode = await prodServer.shutdown("SIGTERM");
      await hungRequest;
      expect(exitCode).toBe(1);
      expect(exitCodes).toEqual([1]);
    } finally {
      prodServer.uninstallSignals();
    }
  });

  it("boots built TanStack Start dist/server/server.js when production artifacts exist", async () => {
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
          const res = await fetch(`${baseUrl}/healthz`, { headers: { connection: "close" } });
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
      expect(await exitPromise).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }, 20_000);
});
