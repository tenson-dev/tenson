import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { runDatabaseMigrations } from "./migrate";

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
    const result = await runDatabaseMigrations(databaseUrl);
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
