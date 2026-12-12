import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";

import { expect, it } from "vitest";

import { repoRoot } from "./workspaces";

it("loads the published UI stylesheet, shadcn and both Tailwind source trees", () => {
  const admin = resolve(repoRoot, "apps/admin/src");
  const ui = resolve(repoRoot, "packages/ui/src");
  const requireAdmin = createRequire(resolve(admin, "routes/__root.tsx"));
  const cssPath = requireAdmin.resolve("@workspace/ui/globals.css");
  // Glob 中的 /**/ 属于引号内的路径，不能当作 CSS 注释删除。
  const css = readFileSync(cssPath, "utf8").replaceAll(
    /"[^"]*"|'[^']*'|\/\*[\s\S]*?\*\//gu,
    (token) => (token.startsWith("/*") ? "" : token),
  );
  expect(css).toMatch(/@import\s+["']shadcn\/tailwind\.css["']/u);
  createRequire(cssPath).resolve("shadcn/tailwind.css");

  const roots = new Set([admin, ui]);
  for (const [, pattern] of css.matchAll(/@source\s+["']([^"']+)["']/gu)) {
    const files = globSync(pattern!, { cwd: dirname(cssPath) })
      .filter((file) => /\.[jt]sx?$/u.test(file))
      .map((file) => resolve(dirname(cssPath), file));
    expect(files.length, `${cssPath} — @source "${pattern}" 未匹配源码`).toBeGreaterThan(0);
    for (const root of roots) {
      if (files.some((file) => file.startsWith(root + sep))) roots.delete(root);
    }
  }
  expect([...roots], "缺少 Tailwind @source 扫描目录").toEqual([]);
});
