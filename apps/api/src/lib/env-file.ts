import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Walks upward from the given starting directories (compiled `dist/` or `src/` and `process.cwd()`)
 * to locate the nearest workspace `.env` file, stopping at `pnpm-workspace.yaml` or filesystem root.
 * Deliberately imports only `node:fs` and `node:path` so entrypoints can load `.env` before ESM
 * telemetry/DB/HTTP modules evaluate.
 */
export function findWorkspaceEnvFile(
  startDirs: readonly string[] = [import.meta.dirname, process.cwd()],
): string | null {
  const visited = new Set<string>();

  for (const startDir of startDirs) {
    if (!startDir) continue;
    let current = resolve(startDir);

    while (!visited.has(current)) {
      visited.add(current);

      const candidate = resolve(current, ".env");
      if (existsSync(candidate)) {
        return candidate;
      }

      if (existsSync(resolve(current, "pnpm-workspace.yaml"))) {
        break;
      }

      const parent = dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  return null;
}

/**
 * Loads the nearest workspace `.env` file into `process.env` when present without overwriting
 * variables already supplied by the container or shell environment.
 */
export function loadWorkspaceEnvFile(startDirs?: readonly string[]): string | null {
  const envPath = findWorkspaceEnvFile(startDirs);
  if (envPath) {
    process.loadEnvFile(envPath);
  }
  return envPath;
}
