import { once } from "node:events";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const SECURITY_HEADERS = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(self), geolocation=()",
};

function applySecurityHeaders(res) {
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(header, value);
}

function parseOrigin(proto, host) {
  if ((proto !== "http" && proto !== "https") || !host || /[\s,/@\\?#%]/u.test(host)) {
    return null;
  }
  return URL.parse(`${proto}://${host}`);
}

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
    trustProxy = false,
    appUrl,
    signalTarget = process,
    exit = (code) => process.exit(code),
    installSignals = true,
    quiet = false,
  } = options;

  if (typeof fetchHandler !== "function") {
    throw new Error("createAdminProdServer requires a fetchHandler function");
  }
  if (
    !Number.isSafeInteger(drainDelayMs) ||
    drainDelayMs < 0 ||
    !Number.isSafeInteger(shutdownTimeoutMs) ||
    shutdownTimeoutMs <= drainDelayMs
  ) {
    throw new Error(
      "SHUTDOWN_DRAIN_DELAY_MS must be non-negative and less than SHUTDOWN_TIMEOUT_MS",
    );
  }
  const publicUrl = appUrl ? URL.parse(appUrl) : null;
  if (trustProxy && (!publicUrl || !parseOrigin(publicUrl.protocol.slice(0, -1), publicUrl.host))) {
    throw new Error("APP_URL must be an HTTP(S) URL when ADMIN_TRUST_PROXY=true");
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

  async function tryServeStatic(req, res, pathname, decodedPathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return false;
    }
    const relativePath = decodedPathname.replace(/^\/+/, "");
    if (!relativePath) return false;

    const filePath = resolve(resolvedClientDistDir, relativePath);
    if (
      filePath !== resolvedClientDistDir &&
      !filePath.startsWith(`${resolvedClientDistDir}${sep}`)
    ) {
      return false;
    }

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

  function getRequestTarget(req) {
    const proto = req.headers["x-forwarded-proto"];
    const host = req.headers["x-forwarded-host"];
    const forwardedIp = req.headers["x-forwarded-for"];
    const requestTarget = req.url ?? "/";
    if (!requestTarget.startsWith("/") || requestTarget.startsWith("//")) return null;

    let origin = parseOrigin("http", req.headers.host);
    let clientIp = req.socket.remoteAddress;
    if (trustProxy && (proto !== undefined || host !== undefined || forwardedIp !== undefined)) {
      // The edge overwrites these headers. Reject incomplete chains and origins outside APP_URL.
      origin = parseOrigin(proto, host);
      if (!origin || origin.origin !== publicUrl?.origin || !forwardedIp || !isIP(forwardedIp)) {
        return null;
      }
      clientIp = forwardedIp;
    }
    if (!origin || (req.headersDistinct.host?.length ?? 0) > 1) return null;
    const url = URL.parse(requestTarget, origin);
    if (!url || url.origin !== origin.origin) return null;
    return { url, clientIp };
  }

  function toWebRequest(req, { url, clientIp }) {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (
        value === undefined ||
        key.startsWith("x-forwarded-") ||
        key === "forwarded" ||
        key === "x-real-ip"
      )
        continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          headers.append(key, item);
        }
      } else {
        headers.set(key, value);
      }
    }
    headers.set("host", url.host);
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    if (clientIp) headers.set("x-forwarded-for", clientIp);

    const method = req.method ?? "GET";
    const hasBody = method !== "GET" && method !== "HEAD";
    return new Request(url, {
      method,
      headers,
      ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}),
    });
  }

  async function writeWebResponse(webResponse, res) {
    res.setHeaders(webResponse.headers);
    applySecurityHeaders(res);
    res.writeHead(webResponse.status);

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
    applySecurityHeaders(res);
    const target = getRequestTarget(req);
    if (!target) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Bad Request");
      return;
    }
    const { url: parsedUrl } = target;

    if (parsedUrl.pathname === "/livez") {
      res.writeHead(200, { "cache-control": "no-store" });
      res.end();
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
    if (draining) {
      res.writeHead(503, { "cache-control": "no-store", connection: "close" });
      res.end();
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
      if (await tryServeStatic(req, res, parsedUrl.pathname, decodedPathname)) {
        return;
      }

      const webRequest = toWebRequest(req, target);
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

  async function listen() {
    await once(server.listen(port, host), "listening");
    const address = server.address();
    boundPort = address && typeof address !== "string" ? address.port : port;
    logStdout({
      level: "info",
      scope: "admin:ssr",
      host,
      port: boundPort,
      message: `admin SSR server listening on http://${host}:${boundPort}`,
    });
    return { host, port: boundPort };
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
  const shutdownTimeoutMs = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? "10000");
  const drainDelayMs = Number(process.env.SHUTDOWN_DRAIN_DELAY_MS ?? "0");
  const trustedProxy = process.env.ADMIN_TRUST_PROXY ?? "false";
  if (trustedProxy !== "true" && trustedProxy !== "false") {
    throw new Error("ADMIN_TRUST_PROXY must be true or false");
  }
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
    drainDelayMs,
    shutdownTimeoutMs,
    trustProxy: trustedProxy === "true",
    appUrl: process.env.APP_URL,
  });

  await prodServer.listen();
}

if (import.meta.main) {
  await runMain();
}
