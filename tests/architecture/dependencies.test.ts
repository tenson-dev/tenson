import { expect, it } from "vitest";

import { allowedPackages, dependencyError, manifests, packages } from "./workspaces";

it("keeps the workspace dependency matrix aligned with the application and package directories", () => {
  expect(
    manifests
      .map(({ dir }) => dir)
      .filter((dir) => /^(apps|packages)\//u.test(dir))
      .sort(),
  ).toEqual(Object.keys(allowedPackages).sort());
});

it("enforces dependency direction, catalog versions and tool ownership", () => {
  const devOnly = new Set([
    "tailwindcss",
    "@tailwindcss/vite",
    "shadcn",
    "testcontainers",
    "vitest",
    "drizzle-kit",
    "typescript",
    "esbuild",
    "vite",
    "tsx",
    "happy-dom",
    "@playwright/test",
  ]);
  const usage = new Map<string, { file: string; version: string }[]>();
  const errors: string[] = [];
  for (const { file, dir, pkg } of manifests) {
    for (const section of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ] as const) {
      const dev = section === "devDependencies";
      for (const [dep, version] of Object.entries(pkg[section] ?? {})) {
        const location = `${file} ${section}.${dep}`;
        const reason = dependencyError(dir, dep, dev);
        if (reason) errors.push(`${location} — ${reason}`);
        if (version === "latest") errors.push(`${location} — 指定版本或使用 catalog:`);
        if (!dev && (devOnly.has(dep) || dep.startsWith("@testcontainers/"))) {
          errors.push(`${location} — 移至 devDependencies`);
        }
        if (version.startsWith("workspace:")) {
          if (allowedPackages[dir] && (!packages.has(dep) || version.includes("/"))) {
            errors.push(`${location} — 使用工作区包的真实名称`);
          }
          continue;
        }
        if (section === "peerDependencies") continue;
        const entries = usage.get(dep) ?? [];
        entries.push({ file, version });
        usage.set(dep, entries);
      }
    }
  }
  for (const [dep, entries] of usage) {
    if (new Set(entries.map((entry) => entry.file)).size < 2) continue;
    for (const { file, version } of entries) {
      if (version !== "catalog:")
        errors.push(`${file} — ${dep} 使用 pnpm-workspace.yaml 中的 catalog:`);
    }
  }
  expect(errors).toEqual([]);
});
