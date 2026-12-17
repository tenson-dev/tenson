import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, listFiles } from "../support/architecture";

describe("ADR-0001 & ADR-0011 architecture boundary for apps/admin", () => {
  it("keeps auth, database, and redis packages out of admin build artifacts", () => {
    const distDir = resolve(import.meta.dirname, "../../dist");
    const clientDistDir = resolve(distDir, "client");
    expect(existsSync(clientDistDir), "缺少 dist/client，请先运行 pnpm --filter admin build").toBe(
      true,
    );
    const clientScripts = listFiles(clientDistDir, /\.(js|mjs|cjs)$/);
    expect(
      clientScripts.length,
      "dist/client 中缺少客户端脚本，请先运行 pnpm --filter admin build",
    ).toBeGreaterThan(0);

    const forbiddenBundleToken =
      /drizzle-orm|pg-pool|ioredis|@workspace\/(?:agent\/server|metering)|AI_API_KEY|AI_PROVIDER_BASE_URL|@tanstack\/(?:react-ai-devtools|ai-devtools-core|ai-openai)|AiDevtoolsPanel|aiDevtoolsPlugin|tanstack-ai-devtools|tanstack\.ai\.devtools\.eventClient/;
    for (const filePath of listFiles(distDir, /\.(js|mjs|cjs|css|html|json|map)$/)) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `Excel project fixture leaked into bundle ${filePath}`).not.toMatch(
        /example:project:|\/api\/projects\/(?:import|export)|test_excel_projects/,
      );
      expect(content, `Forbidden auth engine reference in bundle ${filePath}`).not.toMatch(
        forbiddenAuthReference,
      );
      expect(content, `Server-only code leaked into bundle ${filePath}`).not.toMatch(
        forbiddenBundleToken,
      );
    }

    for (const filePath of clientScripts) {
      const content = readFileSync(filePath, "utf8");
      expect(content, `SSR-only helper leaked into client bundle ${filePath}`).not.toContain(
        "getRequestHeader",
      );
    }
  });
});
