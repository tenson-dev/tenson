import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * Zero-dependency production SSR & static asset server factory for `apps/admin`.
 * Encapsulates static-asset security (`.map` blocking, traversal/null-byte guard),
 * immutable asset caching, Node-to-Web Fetch streaming with multi `Set-Cookie`,
 * `/healthz` 503 draining, and bounded watchdog graceful shutdown.
 */
export function createAdminProdServer(options) {
  const {
    fetchHandler,
    clientDistDir,
    host = "0.0.0.0",
    port = 3000,
    drainDelayMs = 0,
    shutdownTimeoutMs = 10_000,
    signalTarget = process,
    exit = (code) => process.exit(code),
    installSignals = true,
    quiet = false,
  } = options;

  if (typeof fetchHandler !== "function") {
    throw new Error("createAdminProdServer requires a fetchHandler function");
  }

  const resolvedClientDistDir = resolve(clientDistDir);
  let draining = false;
  let boundPort = port;
  let shutdownPromise = null;

  function logStdout(payload) {
    if (quiet) return;
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  function logStderr(payload) {
    if (quiet) return;
    process.stderr.write(`${JSON.stringify(payload)}\n`);
  }

  function resolveStaticFilePath(rawPathname) {
    let decoded;
    try {
      decoded = decodeURIComponent(rawPathname);
    } catch {
      return null;
    }
    if (decoded.includes("\0")) return null;
    if (decoded.toLowerCase().endsWith(".map")) return null;

    const trimmed = decoded.replace(/^\/+/, "");
    if (!trimmed) return null;

    const candidate = resolve(resolvedClientDistDir, trimmed);
    if (
      candidate !== resolvedClientDistDir &&
      !candidate.startsWith(`${resolvedClientDistDir}${sep}`)
    ) {
      return null;
    }
    return candidate;
  }

  async function tryServeStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return false;
    }
    const filePath = resolveStaticFilePath(pathname);
    if (!filePath) return false;

    let fileStat;
    try {
      fileStat = await stat(filePath);
    } catch {
      return false;
    }
    if (!fileStat.isFile()) return false;

    const ext = extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
    const cacheControl = pathname.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=300";

    res.writeHead(200, {
      "content-type": contentType,
      "content-length": String(fileStat.size),
      "cache-control": cacheControl,
    });

    if (req.method === "HEAD") {
      res.end();
      return true;
    }

    try {
      await pipeline(createReadStream(filePath), res);
    } catch {
      if (!res.destroyed) {
        res.destroy();
      }
    }
    return true;
  }

  function toWebRequest(req) {
    const reqHost = req.headers.host ?? `127.0.0.1:${boundPort}`;
    const forwardedProto = req.headers["x-forwarded-proto"];
    const proto =
      typeof forwardedProto === "string" && forwardedProto.trim()
        ? forwardedProto.split(",")[0].trim()
        : "http";
    const url = `${proto}://${reqHost}${req.url ?? "/"}`;

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, item);
        }
      } else {
        headers.set(key, value);
      }
    }

    const method = req.method ?? "GET";
    const hasBody = method !== "GET" && method !== "HEAD";
    return new Request(url, {
      method,
      headers,
      ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
    });
  }

  async function writeWebResponse(webResponse, res) {
    const headers = {};
    const setCookies =
      typeof webResponse.headers.getSetCookie === "function"
        ? webResponse.headers.getSetCookie()
        : [];

    for (const [key, value] of webResponse.headers.entries()) {
      if (key.toLowerCase() === "set-cookie") continue;
      headers[key] = value;
    }
    if (setCookies.length > 0) {
      headers["set-cookie"] = setCookies;
    }

    res.writeHead(webResponse.status, headers);

    if (!webResponse.body) {
      res.end();
      return;
    }

    try {
      const nodeStream = Readable.fromWeb(webResponse.body);
      await pipeline(nodeStream, res);
    } catch {
      if (!res.destroyed) {
        res.destroy();
      }
    }
  }

  async function handleRequest(req, res) {
    const parsedUrl = URL.parse(
      req.url ?? "/",
      `http://${req.headers.host ?? `127.0.0.1:${boundPort}`}`,
    );
    if (!parsedUrl) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }

    if (parsedUrl.pathname === "/healthz") {
      const status = draining ? 503 : 200;
      const payload = JSON.stringify({
        status: draining ? "draining" : "ok",
        timestamp: new Date().toISOString(),
      });
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(payload);
      return;
    }

    // Never serve or SSR-route SourceMap probes (including percent-encoded `.map` paths)
    let decodedPathname = parsedUrl.pathname;
    try {
      decodedPathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (decodedPathname.includes("\0")) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    if (decodedPathname.toLowerCase().endsWith(".map")) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    try {
      if (await tryServeStatic(req, res, parsedUrl.pathname)) {
        return;
      }

      const webRequest = toWebRequest(req);
      const webResponse = await fetchHandler(webRequest);
      await writeWebResponse(webResponse, res);
    } catch (error) {
      logStderr({
        level: "error",
        scope: "admin:ssr",
        method: req.method,
        path: parsedUrl.pathname,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("Internal Server Error");
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  function shutdown(signal = "SIGTERM") {
    if (shutdownPromise) {
      return shutdownPromise;
    }
    draining = true;

    logStdout({
      level: "info",
      scope: "admin:ssr",
      signal,
      message: "admin SSR server draining and shutting down",
    });

    shutdownPromise = new Promise((resolveExit) => {
      let settled = false;
      const finish = (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        exit(code);
        resolveExit(code);
      };

      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        finish(1);
      }, shutdownTimeoutMs);
      timer.unref?.();

      const beginClose = () => {
        server.close(() => {
          finish(0);
        });
        server.closeIdleConnections?.();
      };

      if (drainDelayMs > 0) {
        const delayTimer = setTimeout(beginClose, drainDelayMs);
        delayTimer.unref?.();
      } else {
        beginClose();
      }
    });

    return shutdownPromise;
  }

  const onSigterm = () => {
    void shutdown("SIGTERM");
  };
  const onSigint = () => {
    void shutdown("SIGINT");
  };

  if (installSignals) {
    signalTarget.on("SIGTERM", onSigterm);
    signalTarget.on("SIGINT", onSigint);
  }

  function uninstallSignals() {
    if (!installSignals) return;
    signalTarget.off("SIGTERM", onSigterm);
    signalTarget.off("SIGINT", onSigint);
  }

  function listen() {
    return new Promise((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(port, host, () => {
        server.off("error", rejectListen);
        const address = server.address();
        boundPort = address && typeof address !== "string" ? address.port : port;
        logStdout({
          level: "info",
          scope: "admin:ssr",
          host,
          port: boundPort,
          message: `admin SSR server listening on http://${host}:${boundPort}`,
        });
        resolveListen({ host, port: boundPort });
      });
    });
  }

  return {
    server,
    listen,
    shutdown,
    uninstallSignals,
    isDraining: () => draining,
  };
}

async function runMain() {
  const port = Number.parseInt(process.env.PORT ?? process.env.ADMIN_PORT ?? "3000", 10);
  const host = process.env.HOST ?? "0.0.0.0";
  const shutdownTimeoutMs = Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? "10000", 10);
  const clientDistDir = resolve(import.meta.dirname, "dist/client");
  const serverEntryPath = resolve(import.meta.dirname, "dist/server/server.js");

  const serverModule = await import(serverEntryPath);
  const fetchHandler = serverModule?.default?.fetch;
  if (typeof fetchHandler !== "function") {
    throw new Error(
      `Expected TanStack Start server entry at ${serverEntryPath} to export default.fetch()`,
    );
  }

  const prodServer = createAdminProdServer({
    fetchHandler,
    clientDistDir,
    host,
    port,
    shutdownTimeoutMs,
  });

  await prodServer.listen();
}

const isMainModule =
  Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  await runMain();
}
