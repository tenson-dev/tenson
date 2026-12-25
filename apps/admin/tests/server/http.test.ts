import { EventEmitter, once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createAdminProdServer } from "../../server.mjs";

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

  it("announces a single successful start after a failed listen and forwards separate cookies", async () => {
    const host = "127.0.0.1";
    await using blocker = createServer();
    await once(blocker.listen(0, host), "listening");
    const address = blocker.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    const cookies = ["a=1; Path=/", "b=2; Expires=Wed, 21 Oct 2037 07:28:00 GMT"];
    const app = createAdminProdServer({
      clientDistDir: createTempStaticFixture().clientDir,
      host,
      port: address.port,
      installSignals: false,
      fetchHandler: () =>
        new Response("ok", {
          headers: cookies.map((value): [string, string] => ["Set-Cookie", value]),
        }),
    });
    await using server = app.server;
    using log = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await expect(app.listen()).rejects.toMatchObject({ code: "EADDRINUSE" });
    await once(blocker.close(), "close");
    const { port } = await app.listen();
    expect(server.listening).toBe(true);
    expect(
      log.mock.calls.filter(([line]) => String(line).includes("admin SSR server listening")),
    ).toHaveLength(1);
    const response = await fetch("http://" + host + ":" + port, {
      headers: { connection: "close" },
    });
    expect(response.headers.getSetCookie()).toEqual(cookies);
    expect(response.headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(self), geolocation=()",
    );
    expect(await response.text()).toBe("ok");
  });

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
      expect(cssRes.headers.get("strict-transport-security")).toBe("max-age=31536000");
      expect(cssRes.headers.get("x-frame-options")).toBe("DENY");
      expect(cssRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(cssRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(cssRes.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
      expect(cssRes.headers.get("permissions-policy")).toBe(
        "camera=(), microphone=(self), geolocation=()",
      );
      expect(cssRes.headers.get("x-content-type-options")).toBe("nosniff");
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

  it("uses the configured proxy origin and client address and rejects invalid forwarded requests", async () => {
    const { clientDir } = createTempStaticFixture();
    const signalTarget = new EventEmitter();

    const prodServer = createAdminProdServer({
      clientDistDir: clientDir,
      host: "127.0.0.1",
      port: 0,
      signalTarget,
      trustProxy: true,
      appUrl: "https://admin.example.com",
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
        return new Response(
          JSON.stringify({
            origin: url.origin,
            ip: req.headers.get("x-forwarded-for"),
            method: req.method,
            body,
          }),
          {
            status: 201,
            headers,
          },
        );
      },
    });

    const { port } = await prodServer.listen();
    const baseUrl = `http://127.0.0.1:${port}`;
    const proxyHeaders = {
      "x-forwarded-host": "admin.example.com",
      "x-forwarded-proto": "https",
      "x-forwarded-for": "2001:db8::123",
      connection: "close",
    };

    try {
      const postRes = await fetch(`${baseUrl}/submit`, {
        method: "POST",
        headers: {
          ...proxyHeaders,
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
        origin: "https://admin.example.com",
        ip: "2001:db8::123",
        method: "POST",
        body: "hello-ssr",
      });
      for (const invalid of [
        { "x-forwarded-proto": "https, http" },
        { "x-forwarded-proto": "ftp" },
        { "x-forwarded-host": "evil.example.com" },
        { "x-forwarded-host": "admin.example.com@evil.example.com" },
        { "x-forwarded-for": "203.0.113.1, 203.0.113.2" },
      ]) {
        const response = await fetch(`${baseUrl}/submit`, {
          headers: { ...proxyHeaders, ...invalid },
        });
        expect(response.status).toBe(400);
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      }

      const crashRes = await fetch(`${baseUrl}/crash`, { headers: { connection: "close" } });
      expect(crashRes.status).toBe(500);
      expect(crashRes.headers.get("x-frame-options")).toBe("DENY");
      expect(await crashRes.text()).toBe("Internal Server Error");
    } finally {
      await prodServer.shutdown("SIGTERM");
      prodServer.uninstallSignals();
    }
  });

  it("uses the socket peer and direct HTTP origin when proxy trust is disabled", async () => {
    const app = createAdminProdServer({
      clientDistDir: createTempStaticFixture().clientDir,
      host: "127.0.0.1",
      port: 0,
      installSignals: false,
      quiet: true,
      fetchHandler: (req) =>
        Response.json({
          url: req.url,
          ip: req.headers.get("x-forwarded-for"),
          forwarded: req.headers.get("forwarded"),
        }),
    });
    await using _server = app.server;
    const { port } = await app.listen();
    const url = `http://127.0.0.1:${port}/request`;
    const res = await fetch(url, {
      headers: {
        "x-forwarded-for": "203.0.113.5",
        "x-forwarded-proto": "https",
        "x-forwarded-host": "evil.example.com",
        forwarded: "for=203.0.113.5",
      },
    });
    expect(await res.json()).toEqual({ url, ip: "127.0.0.1", forwarded: null });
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
});
