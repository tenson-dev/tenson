import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const apiSrcDir = resolve(import.meta.dirname, "../../src");

describe("Observability unit tests (env discovery, logger redaction/context, telemetry)", () => {
  it("keeps ESM preload entrypoints free of static HTTP, DB, Auth, and Redis imports", () => {
    const indexPath = resolve(apiSrcDir, "index.ts");
    const workerPath = resolve(apiSrcDir, "worker.ts");
    expect(existsSync(indexPath)).toBe(true);
    expect(existsSync(workerPath)).toBe(true);

    const forbiddenStaticImport =
      /^\s*import\s+(?:type\s+)?[\s\S]*?from\s+["'](?:\.\/env|\.\/app|@workspace\/db|@workspace\/auth\/server|ioredis|@hono\/node-server)["']/m;

    for (const filePath of [indexPath, workerPath]) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Static forbidden import in ${filePath}`).not.toMatch(forbiddenStaticImport);
    }
  });
});
