import { existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Loads the monorepo root `.env` file into `process.env` when present so both the API server
 * entrypoint and standalone CLI scripts (e.g. `seed.ts`) share identical env resolution.
 */
export function loadWorkspaceEnvFile(): void {
  const envPath = resolve(import.meta.dirname, "../../../../.env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}
