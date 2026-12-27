import { hash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { parseJob, type Job, MiB } from "./protocol.ts";

export interface Executor {
  probe(): Promise<string>;
  run(job: Job, signal: AbortSignal): Promise<unknown>;
}

export function createGateway(
  token: string | undefined,
  executor: Executor,
  { maxBytes = 48 * MiB, concurrency = 4 } = {},
) {
  if (!token || !/^[!-~]{1,4096}$/.test(token)) throw new Error("Invalid SANDBOX_GATEWAY_TOKEN");
  // Comparing fixed-size digests also covers credentials of different lengths.
  const expected = hash("sha256", "Bearer " + token, "buffer");
  let active = 0;
  return createServer({ requestTimeout: 30000 }, (req, res) => {
    void handle(req, res);
  });
  async function handle(req: IncomingMessage, res: ServerResponse) {
    function send(status: number, body: unknown = { ok: false }) {
      if (res.headersSent || res.writableEnded) return;
      if (!req.complete) res.setHeader("Connection", "close");
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    }
    if (req.method !== "POST" || (req.url !== "/probe" && req.url !== "/run")) return send(404);
    if (!timingSafeEqual(expected, hash("sha256", req.headers.authorization ?? "", "buffer")))
      return send(401);
    if (Number(req.headers["content-length"]) > maxBytes) return send(413);
    if (active >= concurrency) return send(429);
    active++;
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > maxBytes) return send(413);
        chunks.push(chunk);
      }
      if (req.url === "/probe")
        return send(200, { ok: true, runtimeVersion: (await executor.probe()).slice(0, 100) });
      let job: Job;
      try {
        job = parseJob(
          JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks))),
        );
      } catch {
        return send(400);
      }
      return send(200, await executor.run(job, controller.signal));
    } catch {
      // Executor exceptions can contain the script, input files or credentials.
      process.stderr.write(`[sandbox-gateway] ${req.url} request failed (503)\n`);
      send(503);
    } finally {
      active--;
    }
  }
}
