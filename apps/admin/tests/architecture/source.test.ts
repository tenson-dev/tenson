import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, listFiles } from "../support/architecture";

const srcDir = resolve(import.meta.dirname, "../../src");

describe("ADR-0001 & ADR-0011 architecture boundary for apps/admin", () => {
  it("keeps auth engine references and backend imports out of admin source", () => {
    const forbiddenImport =
      /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)["'](?:@workspace\/db|drizzle-orm|pg|ioredis|(?:\.\.\/)+(?:api|packages\/(?:auth|db)))(?:\/|["'])/;

    const sourceFiles = [
      ...listFiles(srcDir, /\.(ts|tsx|js|jsx|mjs|cjs)$/),
      resolve(srcDir, "../server.mjs"),
    ];
    for (const filePath of sourceFiles) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Forbidden auth engine reference in ${filePath}`).not.toMatch(
        forbiddenAuthReference,
      );
      expect(source, `Forbidden server import detected in ${filePath}`).not.toMatch(
        forbiddenImport,
      );
    }
  });

  it("enforces GLOSSARY.md canonical terminology across apps/admin/src", () => {
    const menuSearchFile = resolve(srcDir, "lib/menu.ts");

    for (const filePath of listFiles(srcDir, /\.(ts|tsx)$/)) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Use canonical "用户" instead of "账号" in ${filePath}`).not.toContain("账号");
      if (filePath !== menuSearchFile) {
        expect(
          source,
          `Use canonical "操作审计日志" instead of "操作日志" in ${filePath}`,
        ).not.toContain("操作日志");
      }
    }
  });
});
