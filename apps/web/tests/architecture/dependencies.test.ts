import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { expect, it } from "vitest";

const web = resolve(import.meta.dirname, "../..");

it("keeps the Web workspace name used by the build and deployment commands", () => {
  expect(JSON.parse(readFileSync(resolve(web, "package.json"), "utf8")).name).toBe("@tenson/web");
});

it("keeps template GitHub links out of the published documentation site", () => {
  const files = globSync("src/**/*.{ts,tsx}", { cwd: web, exclude: ["**/routeTree.gen.ts"] });
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(readFileSync(resolve(web, file), "utf8"), file).not.toContain("fuma-nama/fumadocs");
  }
});
