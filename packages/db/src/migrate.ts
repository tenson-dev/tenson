import { resolve } from "node:path";

import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { Database } from "./client";

const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../drizzle");

/**
 * Programmatic migration helper for standalone migration CLI and integration test harnesses.
 * Never call this inside HTTP server startup code.
 */
export async function migrateDatabase(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
