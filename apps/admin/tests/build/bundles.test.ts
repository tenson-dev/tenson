import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, listFiles } from "../support/architecture";

describe("ADR-0001, ADR-0011 & ADR-0041 architecture boundary for apps/admin", () => {
  it("keeps server dependencies, provider secrets, AI DevTools and WebMCP out of client and SSR artifacts", () => {
    const distDir = resolve(import.meta.dirname, "../../dist");
    const clientDistDir = resolve(distDir, "client");
    expect(
      existsSync(clientDistDir),
      "缺少 dist/client，请先运行 pnpm --filter @tenson/admin build",
    ).toBe(true);
    expect(existsSync(resolve(distDir, "server/server.js")), "缺少 Admin SSR 入口").toBe(true);
    const clientScripts = listFiles(clientDistDir, /\.(js|mjs|cjs)$/);
    expect(
      clientScripts.length,
      "dist/client 中缺少客户端脚本，请先运行 pnpm --filter @tenson/admin build",
    ).toBeGreaterThan(0);

    const forbiddenBundleToken =
      /drizzle-orm|pg-pool|ioredis|@tenson\/(?:agent\/(?:server|testing|mcp)|metering)|AUTH_SECRET|FIELD_ENCRYPTION_KEY|BLIND_INDEX_KEY|apiKeyEncrypted|PHOENIX_API_KEY|LANGFUSE_SECRET_KEY|@tanstack\/(?:react-ai-devtools|ai-devtools-core|ai-openai|ai-mcp)|AiDevtoolsPanel|aiDevtoolsPlugin|tanstack-ai-devtools|tanstack\.ai\.devtools\.eventClient/;
    const forbiddenWebMcpToken =
      /\b(?:createAgent|registerTools|__tensonAgent)\b|document\.modelContext/;
    const secrets = [process.env.PHOENIX_API_KEY, process.env.LANGFUSE_SECRET_KEY];
    for (const filePath of listFiles(distDir, /\.(js|mjs|cjs|css|html|json|map)$/)) {
      const content = readFileSync(filePath, "utf8");
      // Do not print bundle contents (or the secret itself) on failure.
      expect(
        /example:project:|\/api\/projects\/(?:import|export)|test_excel_projects/.test(content),
        `Excel project fixture leaked into bundle ${filePath}`,
      ).toBe(false);
      expect(
        forbiddenAuthReference.test(content),
        `Forbidden auth engine reference in bundle ${filePath}`,
      ).toBe(false);
      expect(forbiddenBundleToken.test(content), `Server-only code leaked into ${filePath}`).toBe(
        false,
      );
      expect(forbiddenWebMcpToken.test(content), `Dev WebMCP bridge leaked into ${filePath}`).toBe(
        false,
      );
      expect(
        secrets.some((secret) => secret && content.includes(secret)),
        `Provider secret leaked into ${filePath}`,
      ).toBe(false);
    }

    for (const filePath of clientScripts) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `SSR-only helper leaked into client bundle ${filePath}`).not.toContain(
        "getRequestHeader",
      );
    }
  });
});
