import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { runDatabaseMigrations } from "./migrate";
import { parseDbSslEnv } from "./pool";

function loadEnvIfMissing(): void {
  if (process.env.DATABASE_URL?.trim()) {
    return;
  }
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(process.cwd(), "../../.env"),
    resolve(import.meta.dirname, "../../../.env"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      break;
    }
  }
}

function parseOptionalNonNegativeInt(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

async function main(): Promise<void> {
  loadEnvIfMissing();

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    process.stderr.write(
      `${JSON.stringify({
        level: "error",
        scope: "db:migrate",
        message: "DATABASE_URL is required to run standalone database migrations",
      })}\n`,
    );
    process.exitCode = 1;
    return;
  }

  try {
    const result = await runDatabaseMigrations(databaseUrl, {
      lockTimeoutMs: parseOptionalNonNegativeInt(process.env.DB_MIGRATION_LOCK_TIMEOUT_MS),
      statementTimeoutMs: parseOptionalNonNegativeInt(
        process.env.DB_MIGRATION_STATEMENT_TIMEOUT_MS,
      ),
      includeDemoModules: process.env.ENABLE_DEMO_MODULES === "true",
      ssl: parseDbSslEnv(process.env),
    });
    process.stdout.write(
      `${JSON.stringify({
        level: "info",
        scope: "db:migrate",
        message: "Database migrations applied successfully",
        durationMs: result.durationMs,
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({
        level: "error",
        scope: "db:migrate",
        message: "Database migration failed",
        error: error instanceof Error ? error.message : String(error),
      })}\n`,
    );
    process.exitCode = 1;
  }
}

await main();
