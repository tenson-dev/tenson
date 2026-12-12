import { globSync } from "node:fs";
import { resolve } from "node:path";

export const forbiddenAuthReference = /\bbetter[- ]auth\b|@workspace\/auth\b/iu;
export const repoRoot = resolve(import.meta.dirname, "../..");
export const workspaceManifestPaths = globSync(
  ["apps/*/package.json", "packages/*/package.json", "tooling/*/package.json"],
  { cwd: repoRoot },
);
