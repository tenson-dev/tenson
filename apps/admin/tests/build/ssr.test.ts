import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { publicSettingsDefaults } from "@tenson/shared/settings";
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
      "缺少 dist/server/server.js，请先运行 pnpm --filter @tenson/admin build",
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

      const robots = await fetch(`${baseUrl}/robots.txt`);
      expect(robots.status).toBe(200);
      expect(robots.headers.get("content-type")).toContain("text/plain");
      expect((await robots.text()).trim()).toBe("User-agent: *\nDisallow: /");

      const loginRes = await fetch(`${baseUrl}/login`, { headers: { connection: "close" } });
      expect(loginRes.status).toBe(200);
      expect(loginRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const loginHtml = await loginRes.text();
      const head = loginHtml.match(/<head\b[^>]*>(.*?)<\/head>/su)?.[1];
      expect(head).toContain('<meta name="robots" content="noindex, nofollow"');
      expect(loginHtml).toContain('src="/tenson.svg"');
      expect(loginHtml).toContain('rel="icon" href="/favicon.svg"');
      expect((await fetch(`${baseUrl}/favicon.svg`)).headers.get("content-type")).toContain(
        "image/svg+xml",
      );

      await using api = createHttpServer((request, response) => {
        response.setHeader("content-type", "application/json");
        if (request.url === "/api/public/settings") {
          response.end(
            JSON.stringify({
              ...publicSettingsDefaults,
              siteName: "Build Test Brand",
              logoUrl: "/favicon.svg?logo",
              faviconUrl: "/favicon.svg?brand",
              loginBackgroundUrl: "/favicon.svg?backdrop",
              loginSubtitle: "Welcome <script>BRAND</script>",
              footerCopyright: "Build Test Copyright",
              primaryColor: "emerald",
              radiusPreset: "compact",
            }),
          );
        } else if (request.url === "/api/auth-config") {
          response.end(
            JSON.stringify({ mailConfigured: false, captcha: { provider: "none", siteKey: null } }),
          );
        } else {
          const status = request.headers.cookie === "sid=forbidden" ? 403 : 503;
          response.writeHead(status);
          response.end(
            JSON.stringify({
              code: status === 403 ? "FORBIDDEN" : "SERVICE_UNAVAILABLE",
              message: "Upstream failure",
              requestId: "upstream-build-test",
            }),
          );
        }
      });
      await once(api.listen(closedApiPort, "127.0.0.1"), "listening");

      const branded = await fetch(`${baseUrl}/login`);
      const html = await branded.text();
      expect(branded.status).toBe(200);
      const styles = Array.from(html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gu));
      expect(styles.length).toBeGreaterThan(0);
      for (const [, href] of styles) {
        const css = await fetch(new URL(href!, baseUrl));
        expect(css.status).toBe(200);
        expect(css.headers.get("content-type")).toContain("text/css");
        expect((await css.text()).length).toBeGreaterThan(0);
      }
      expect(html).toContain('data-brand-primary="emerald"');
      expect(html).toContain('data-brand-radius="compact"');
      expect(html).toContain('rel="icon" href="/favicon.svg?brand"');
      expect(html).toContain('src="/favicon.svg?logo"');
      expect(html).not.toContain('src="/tenson.svg"');
      expect(html).toContain('src="/favicon.svg?backdrop"');
      expect(html).toContain("Welcome &lt;script&gt;BRAND&lt;/script&gt;");
      expect(html).toContain("Build Test Copyright");
      expect(html).not.toContain("challenges.cloudflare.com");

      for (const path of ["/", "/change-password?redirect=%2Faccount"]) {
        const forbidden = await fetch(`${baseUrl}${path}`, {
          headers: { cookie: "sid=forbidden" },
        });
        expect(forbidden.status).toBe(403);
        expect(await forbidden.text()).toContain("暂无访问权限");
        const unavailable = await fetch(`${baseUrl}${path}`, {
          headers: { cookie: "sid=unavailable" },
        });
        expect(unavailable.status).toBe(503);
        const errorHtml = await unavailable.text();
        expect(errorHtml).toContain("HTTP 状态码");
        expect(errorHtml).toContain(">503</dd>");
        expect(errorHtml).toContain("upstream-build-test");
      }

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
