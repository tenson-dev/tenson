import { globSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

export const forbiddenAuthReference = /\bbetter[- ]auth\b|@workspace\/auth\b/iu;
export const repoRoot = resolve(import.meta.dirname, "../..");
export const workspaceManifestPaths = globSync(
  ["apps/*/package.json", "packages/*/package.json", "tooling/*/package.json"],
  { cwd: repoRoot },
);

interface Manifest {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
}

export const manifests = ["package.json", ...workspaceManifestPaths].map((file) => ({
  file,
  dir: dirname(file).split(sep).join("/"),
  pkg: JSON.parse(readFileSync(resolve(repoRoot, file), "utf8")) as Manifest,
}));
export const packages = new Map(manifests.map(({ dir, pkg }) => [pkg.name, { dir, pkg }]));

// 同一张表约束清单和实际导入。tsconfig 是开发工具，不属于运行时依赖图。
export const allowedPackages: Record<string, readonly string[]> = {
  "apps/admin": ["@workspace/api-client", "@workspace/shared", "@workspace/ui"],
  "apps/api": ["@workspace/db", "@workspace/shared"],
  "apps/web": [],
  "packages/api-client": [],
  "packages/db": ["@workspace/shared"],
  "packages/shared": [],
  "packages/ui": [],
};

export function dependencyError(dir: string, name: string, dev = false) {
  if (dir !== "packages/db" && (name === "pg" || name === "drizzle-kit"))
    return "数据库驱动与迁移工具归 packages/db";
  const allowed = allowedPackages[dir];
  if (!allowed) return;
  if (dev && name === "@workspace/tsconfig") return;
  if (name.startsWith("@workspace/") || packages.has(name)) {
    if (!allowed.includes(name)) return `内部依赖只允许 ${allowed.join(", ") || "当前包"}`;
  }
  if (!["apps/api", "packages/db"].includes(dir) && ["drizzle-orm", "ioredis"].includes(name)) {
    return "数据库和缓存依赖归 apps/api 与 packages/db";
  }
  if (dir === "packages/shared" && !dev && name !== "zod") return "同构工具只依赖 zod";
}
