import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { type MigrationPhase, runDatabaseMigrations } from "./migrate";
import type { DbSslMode } from "./pool";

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

function parseOptionalSslMode(raw: string | undefined): DbSslMode | undefined {
  const value = raw?.trim();
  if (value === "disable" || value === "require" || value === "verify-full") {
    return value;
  }
  return undefined;
}

function parseOptionalBoolean(raw: string | undefined): boolean | undefined {
  const value = raw?.trim().toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return undefined;
}

function parseOptionalPhase(raw: string | undefined): MigrationPhase | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === "all" || value === "expand" || value === "contract") {
    return value;
  }
  throw new Error(`Invalid DB_MIGRATION_PHASE "${raw}": expected "all", "expand", or "contract"`);
}

/**
 * Parses `DB_MIGRATION_EXPORT_BIZ_TYPES` from either:
 * 1. A JSON string array (e.g. `'["sales,west","salesReports"]'`) for lossless codes containing commas, OR
 * 2. A comma-separated list supporting `\,` / `\\` escapes (e.g. `'sales\,west,salesReports'`).
 */
function parseExportBizTypesEnv(raw: string | undefined): string[] {
  if (!raw || raw.trim().length === 0) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(
        `Invalid DB_MIGRATION_EXPORT_BIZ_TYPES JSON array: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new Error("DB_MIGRATION_EXPORT_BIZ_TYPES JSON value must be an array of strings");
    }
    return parsed.filter((item) => item.trim().length > 0);
  }

  const items: string[] = [];
  let current = "";
  let escaped = false;
  for (const ch of raw) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === ",") {
      if (current.trim().length > 0) {
        items.push(current.trim());
      }
      current = "";
      continue;
    }
    current += ch;
  }
  if (escaped) {
    current += "\\";
  }
  if (current.trim().length > 0) {
    items.push(current.trim());
  }
  return items;
}

function parseCliArgs(argv: readonly string[]): {
  readonly exportBizTypes: string[];
  readonly phase?: MigrationPhase;
} {
  const exportBizTypes: string[] = [];
  let phase: MigrationPhase | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--export-biz-type" && i + 1 < argv.length) {
      exportBizTypes.push(argv[i + 1]!);
      i += 1;
    } else if (arg.startsWith("--export-biz-type=")) {
      exportBizTypes.push(arg.slice("--export-biz-type=".length));
    } else if (arg === "--phase" && i + 1 < argv.length) {
      phase = parseOptionalPhase(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith("--phase=")) {
      phase = parseOptionalPhase(arg.slice("--phase=".length));
    }
  }
  return { exportBizTypes, phase };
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
    const cliArgs = parseCliArgs(process.argv.slice(2));
    const exportBizTypes = [
      ...parseExportBizTypesEnv(process.env.DB_MIGRATION_EXPORT_BIZ_TYPES),
      ...cliArgs.exportBizTypes,
    ];
    const phase = cliArgs.phase ?? parseOptionalPhase(process.env.DB_MIGRATION_PHASE);
    const result = await runDatabaseMigrations(databaseUrl, {
      lockTimeoutMs: parseOptionalNonNegativeInt(process.env.DB_MIGRATION_LOCK_TIMEOUT_MS),
      statementTimeoutMs: parseOptionalNonNegativeInt(
        process.env.DB_MIGRATION_STATEMENT_TIMEOUT_MS,
      ),
      exportBizTypes: exportBizTypes.length > 0 ? exportBizTypes : undefined,
      phase,
      ssl: {
        mode: parseOptionalSslMode(process.env.DB_SSL_MODE),
        ca: process.env.DB_SSL_CA?.trim() || undefined,
        rejectUnauthorized: parseOptionalBoolean(process.env.DB_SSL_REJECT_UNAUTHORIZED),
      },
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
