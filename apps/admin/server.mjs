import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const PORT = Number.parseInt(process.env.PORT ?? process.env.ADMIN_PORT ?? "3000", 10);
const HOST = process.env.HOST ?? "0.0.0.0";
const SHUTDOWN_TIMEOUT_MS = Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS ?? "10000", 10);

const CLIENT_DIST_DIR = resolve(import.meta.dirname, "dist/client");
const SERVER_ENTRY_PATH = resolve(import.meta.dirname, "dist/server/server.js");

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

const serverModule = await import(SERVER_ENTRY_PATH);
const fetchHandler = serverModule?.default?.fetch;
if (typeof fetchHandler !== "function") {
  throw new Error(
    `Expected TanStack Start server entry at ${SERVER_ENTRY_PATH} to export default.fetch()`,
  );
}

let draining = false;

function resolveStaticFilePath(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  // Never serve hidden SourceMaps from dist/client
  if (decoded.toLowerCase().endsWith(".map")) return null;

  const trimmed = decoded.replace(/^\/+/, "");
  if (!trimmed) return null;

  const candidate = resolve(CLIENT_DIST_DIR, trimmed);
  if (candidate !== CLIENT_DIST_DIR && !candidate.startsWith(`${CLIENT_DIST_DIR}${sep}`)) {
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
  const host = req.headers.host ?? `127.0.0.1:${PORT}`;
  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto =
    typeof forwardedProto === "string" && forwardedProto.trim()
      ? forwardedProto.split(",")[0].trim()
      : "http";
  const url = `${proto}://${host}${req.url ?? "/"}`;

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
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `127.0.0.1:${PORT}`}`);

  if (url.pathname === "/healthz") {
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

  // Never serve or SSR-route SourceMap probes
  if (url.pathname.toLowerCase().endsWith(".map")) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return;
  }

  try {
    if (await tryServeStatic(req, res, url.pathname)) {
      return;
    }

    const webRequest = toWebRequest(req);
    const webResponse = await fetchHandler(webRequest);
    await writeWebResponse(webResponse, res);
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({
        level: "error",
        scope: "admin:ssr",
        method: req.method,
        path: url.pathname,
        error: error instanceof Error ? error.message : String(error),
      })}\n`,
    );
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

server.listen(PORT, HOST, () => {
  process.stdout.write(
    `${JSON.stringify({
      level: "info",
      scope: "admin:ssr",
      host: HOST,
      port: PORT,
      message: `admin SSR server listening on http://${HOST}:${PORT}`,
    })}\n`,
  );
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  draining = true;

  process.stdout.write(
    `${JSON.stringify({
      level: "info",
      scope: "admin:ssr",
      signal,
      message: "admin SSR server draining and shutting down",
    })}\n`,
  );

  const timer = setTimeout(() => {
    server.closeAllConnections?.();
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  timer.unref?.();

  server.close(() => {
    clearTimeout(timer);
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
