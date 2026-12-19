import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Database, migrateDatabase, resolveMigrationsFolder } from "@workspace/db";

export async function migrateTestDatabaseThrough(db: Database, lastIndex: number) {
  const source = resolveMigrationsFolder();
  const journal = JSON.parse(await readFile(join(source, "meta", "_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIndex);
  const folder = await mkdtemp(join(tmpdir(), "tanstack-test-migration-"));
  try {
    await mkdir(join(folder, "meta"));
    await Promise.all([
      writeFile(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries })),
      ...entries.map(({ tag }) => copyFile(join(source, `${tag}.sql`), join(folder, `${tag}.sql`))),
    ]);
    // Historical migrations include concurrent indexes that cannot share one transaction.
    await migrateDatabase(db, { migrationsFolder: folder });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
