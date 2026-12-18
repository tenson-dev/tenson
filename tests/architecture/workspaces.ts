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
  version?: string;
  description?: string;
  license?: string;
  author?: string | { name?: string; email?: string };
  homepage?: string;
  repository?: string | { type?: string; url?: string; directory?: string };
  bugs?: string | { url?: string };
  keywords?: string[];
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
  "apps/admin": ["@workspace/agent", "@workspace/api-client", "@workspace/shared", "@workspace/ui"],
  "packages/agent": ["@workspace/db", "@workspace/metering", "@workspace/shared"],
  "apps/api": ["@workspace/agent", "@workspace/db", "@workspace/metering", "@workspace/shared"],
  "packages/metering": [],
  "apps/web": [],
  "packages/api-client": [],
  "packages/db": ["@workspace/shared"],
  "packages/shared": [],
  "packages/ui": [],
};

const testLibraries = new Set(["msw", "openapi-msw", "eventsource-parser", "testcontainers"]);
const plopLibraries = new Set(["change-case", "pluralize", "@types/pluralize", "ts-morph"]);
const alternatives = new Map([
  ["debounce", "@tanstack/pacer-lite"],
  ["lodash.debounce", "@tanstack/pacer-lite"],
  ["use-debounce", "@tanstack/pacer-lite"],
  ["camelcase", "change-case"],
  ["snake-case", "change-case"],
  ["pascal-case", "change-case"],
  ["inflection", "pluralize"],
]);

export function dependencyError(
  dir: string,
  name: string,
  usage: "runtime" | "devDependencies" | "test" | "tool" = "runtime",
) {
  const preferred = alternatives.get(name);
  if (preferred) return `请统一使用 ${preferred}`;
  if (plopLibraries.has(name) && (dir !== "tooling/plop" || usage === "runtime"))
    return "代码生成依赖归 tooling/plop 的 devDependencies";
  if (
    usage !== "test" &&
    usage !== "devDependencies" &&
    (testLibraries.has(name) ||
      name.startsWith("@testing-library/") ||
      name.startsWith("@testcontainers/"))
  )
    return "测试工具仅供 tests 使用，依赖放入 devDependencies";
  if (dir !== "packages/db" && (name === "pg" || name === "drizzle-kit"))
    return "数据库驱动与迁移工具归 packages/db";
  if (dir !== "packages/agent" && name === "@tanstack/ai-mcp")
    return "MCP 客户端依赖仅归 packages/agent，业务服务端经 @workspace/agent/mcp 使用";
  const allowed = allowedPackages[dir];
  if (!allowed) return;
  if (usage !== "runtime" && name === "@workspace/tsconfig") return;
  if (name.startsWith("@workspace/") || packages.has(name)) {
    if (!allowed.includes(name)) return `内部依赖只允许 ${allowed.join(", ") || "当前包"}`;
  }
  if (
    !["apps/api", "packages/db", "packages/agent", "packages/metering"].includes(dir) &&
    ["drizzle-orm", "ioredis"].includes(name)
  ) {
    return "数据库和缓存依赖归 apps/api、packages/db、packages/agent 与 packages/metering";
  }
  if (dir === "packages/shared" && usage === "runtime" && name !== "zod")
    return "同构工具只依赖 zod";
}
