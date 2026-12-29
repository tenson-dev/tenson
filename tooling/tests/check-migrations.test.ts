import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ALLOW_MULTIPLE_MIGRATIONS_LABEL,
  DEFAULT_MIGRATIONS_DIR,
  evaluateMigrationDiff,
  parseGitNameStatus,
  parseJournal,
  readPullRequestMigrationContext,
  runMigrationCheck,
  validateMigrationDirectory,
  type MigrationJournal,
} from "../check-migrations";

const repoRoot = resolve(import.meta.dirname, "../..");
const checkMigrationsScript = resolve(repoRoot, "tooling/check-migrations.ts");

function writeMigrationFixture(
  rootDir: string,
  entries: Array<{ idx: number; tag: string; when: number; sql?: string; snapshot?: string }>,
) {
  const migrationsDir = join(rootDir, DEFAULT_MIGRATIONS_DIR);
  const metaDir = join(migrationsDir, "meta");
  mkdirSync(metaDir, { recursive: true });

  const journal: MigrationJournal = {
    version: "7",
    dialect: "postgresql",
    entries: entries.map(({ idx, tag, when }) => ({
      idx,
      version: "7",
      when,
      tag,
      breakpoints: true,
    })),
  };

  writeFileSync(join(metaDir, "_journal.json"), JSON.stringify(journal, null, 2), "utf8");
  for (const entry of entries) {
    const padded = String(entry.idx).padStart(4, "0");
    writeFileSync(
      join(migrationsDir, `${entry.tag}.sql`),
      entry.sql ?? `CREATE TABLE IF NOT EXISTS "${entry.tag}" ("id" serial PRIMARY KEY);\n`,
      "utf8",
    );
    writeFileSync(
      join(metaDir, `${padded}_snapshot.json`),
      entry.snapshot ?? JSON.stringify({ id: entry.tag, tables: {} }),
      "utf8",
    );
  }

  return migrationsDir;
}

function initGitRepo(dir: string) {
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  git(["init", "-b", "develop"]);
  git(["config", "user.name", "Test User"]);
  git(["config", "user.email", "test@example.com"]);
  return git;
}

describe("Database migration PR & directory guard", () => {
  it("validates the real repository migration directory cleanly", () => {
    const errors = validateMigrationDirectory(resolve(repoRoot, DEFAULT_MIGRATIONS_DIR));
    expect(errors).toEqual([]);
  });

  it("detects journal sequence gaps, timestamp regressions, missing files, and orphan artifacts", () => {
    const dir = mkdtempSync(join(tmpdir(), "check-migrations-dir-"));
    try {
      const migrationsDir = writeMigrationFixture(dir, [
        { idx: 0, tag: "0000_initial", when: 1_700_000_000_000 },
        { idx: 2, tag: "0002_gap", when: 1_700_000_000_000 },
      ]);
      writeFileSync(join(migrationsDir, "9999_orphan.sql"), "SELECT 1;\n", "utf8");
      writeFileSync(join(migrationsDir, "meta", "9999_snapshot.json"), "{}", "utf8");
      writeFileSync(join(migrationsDir, "0002_gap.sql"), "   \n", "utf8");

      const errors = validateMigrationDirectory(migrationsDir);
      expect(errors.some((e) => e.includes("expected contiguous idx=1"))).toBe(true);
      expect(errors.some((e) => e.includes('must start with "0001_"'))).toBe(true);
      expect(errors.some((e) => e.includes("strictly greater"))).toBe(true);
      expect(errors.some((e) => e.includes("cannot be empty"))).toBe(true);
      expect(errors.some((e) => e.includes("Missing Drizzle snapshot file"))).toBe(true);
      expect(errors.some((e) => e.includes("Orphan migration SQL file"))).toBe(true);
      expect(errors.some((e) => e.includes("Orphan Drizzle snapshot file"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces at most one new migration per PR by default and honors allow-multiple-migrations", () => {
    const baseJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "7", when: 1000, tag: "0000_initial", breakpoints: true }],
      }),
    );

    const singleNewJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [
          { idx: 0, version: "7", when: 1000, tag: "0000_initial", breakpoints: true },
          { idx: 1, version: "7", when: 2000, tag: "0001_add_feature", breakpoints: true },
        ],
      }),
    );

    const singleDiff = parseGitNameStatus(
      [
        "A\tpackages/db/drizzle/0001_add_feature.sql",
        "A\tpackages/db/drizzle/meta/0001_snapshot.json",
        "M\tpackages/db/drizzle/meta/_journal.json",
      ].join("\n"),
    );

    expect(
      evaluateMigrationDiff({
        diffEntries: singleDiff,
        baseJournal,
        headJournal: singleNewJournal,
      }),
    ).toEqual([]);

    // CR-19: detect historical version/breakpoints mutation and NUL-delimited non-ASCII paths.
    const mutatedJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "8", when: 1000, tag: "0000_initial", breakpoints: false }],
      }),
    );
    expect(
      evaluateMigrationDiff({
        diffEntries: [],
        baseJournal,
        headJournal: mutatedJournal,
      }).some((e) => e.includes("Historical journal entry #0 was mutated")),
    ).toBe(true);

    const nulNonAsciiDiff = parseGitNameStatus(
      "A\0packages/db/drizzle/0001_中文一.sql\0A\0packages/db/drizzle/0002_中文二.sql\0",
    );
    expect(
      evaluateMigrationDiff({
        diffEntries: nulNonAsciiDiff,
      }).some((e) => e.includes("found 2")),
    ).toBe(true);

    const multiNewJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [
          { idx: 0, version: "7", when: 1000, tag: "0000_initial", breakpoints: true },
          { idx: 1, version: "7", when: 2000, tag: "0001_step_one", breakpoints: true },
          { idx: 2, version: "7", when: 3000, tag: "0002_step_two", breakpoints: true },
        ],
      }),
    );

    const multiDiff = parseGitNameStatus(
      [
        "A\tpackages/db/drizzle/0001_step_one.sql",
        "A\tpackages/db/drizzle/0002_step_two.sql",
        "A\tpackages/db/drizzle/meta/0001_snapshot.json",
        "A\tpackages/db/drizzle/meta/0002_snapshot.json",
        "M\tpackages/db/drizzle/meta/_journal.json",
      ].join("\n"),
    );

    const blockedErrors = evaluateMigrationDiff({
      diffEntries: multiDiff,
      baseJournal,
      headJournal: multiNewJournal,
    });
    expect(blockedErrors).toHaveLength(1);
    expect(blockedErrors[0]).toContain("至多新增 1 个");
    expect(blockedErrors[0]).toContain("pnpm db:generate");
    expect(blockedErrors[0]).toContain(ALLOW_MULTIPLE_MIGRATIONS_LABEL);

    expect(
      evaluateMigrationDiff({
        diffEntries: multiDiff,
        baseJournal,
        headJournal: multiNewJournal,
        allowMultiple: true,
      }),
    ).toEqual([]);
  });

  it("blocks modifying or deleting historical migrations, snapshots, or journal entries even when allowMultiple is enabled", () => {
    const baseJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "7", when: 1000, tag: "0000_initial", breakpoints: true }],
      }),
    );
    const mutatedJournal = parseJournal(
      JSON.stringify({
        version: "7",
        dialect: "postgresql",
        entries: [{ idx: 0, version: "7", when: 9999, tag: "0000_initial", breakpoints: true }],
      }),
    );

    const mutatedDiff = parseGitNameStatus(
      [
        "M\tpackages/db/drizzle/0000_initial.sql",
        "D\tpackages/db/drizzle/meta/0000_snapshot.json",
        "M\tpackages/db/drizzle/meta/_journal.json",
      ].join("\n"),
    );

    const errors = evaluateMigrationDiff({
      diffEntries: mutatedDiff,
      baseJournal,
      headJournal: mutatedJournal,
      allowMultiple: true,
    });

    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.some((e) => e.includes("Historical migrations and snapshots"))).toBe(true);
    expect(errors.some((e) => e.includes("Historical journal entry #0 was mutated"))).toBe(true);
  });

  it("reads PR context from GITHUB_EVENT_PATH and executes end-to-end against a git repository under native Node", () => {
    const dir = mkdtempSync(join(tmpdir(), "check-migrations-e2e-"));
    try {
      const git = initGitRepo(dir);
      writeMigrationFixture(dir, [{ idx: 0, tag: "0000_initial", when: 1_700_000_000_000 }]);
      git(["add", "."]);
      git(["commit", "-m", "chore: initial migration"]);
      const baseSha = git(["rev-parse", "HEAD"]);

      // Feature branch adding 2 migrations
      git(["checkout", "-b", "feat/two-migrations"]);
      writeMigrationFixture(dir, [
        { idx: 0, tag: "0000_initial", when: 1_700_000_000_000 },
        { idx: 1, tag: "0001_first", when: 1_700_000_001_000 },
        { idx: 2, tag: "0002_second", when: 1_700_000_002_000 },
      ]);
      git(["add", "."]);
      git(["commit", "-m", "feat: add two migrations"]);

      // Without exemption label -> fails
      const eventWithoutLabel = join(dir, "event-no-label.json");
      writeFileSync(
        eventWithoutLabel,
        JSON.stringify({
          pull_request: {
            base: { sha: baseSha, ref: "develop" },
            head: { sha: git(["rev-parse", "HEAD"]) },
            labels: [{ name: "area:db" }],
          },
        }),
        "utf8",
      );

      expect(readPullRequestMigrationContext({ GITHUB_EVENT_PATH: eventWithoutLabel })).toEqual({
        baseSha,
        headSha: git(["rev-parse", "HEAD"]),
        labels: ["area:db"],
      });

      const failedPr = spawnSync(process.execPath, [checkMigrationsScript, "--pr"], {
        cwd: dir,
        env: { ...process.env, GITHUB_EVENT_PATH: eventWithoutLabel },
        encoding: "utf8",
      });
      expect(failedPr.status).toBe(1);
      expect(failedPr.stderr).toContain(ALLOW_MULTIPLE_MIGRATIONS_LABEL);

      // With exemption label -> passes
      const eventWithLabel = join(dir, "event-with-label.json");
      writeFileSync(
        eventWithLabel,
        JSON.stringify({
          pull_request: {
            base: { sha: baseSha, ref: "develop" },
            head: { sha: git(["rev-parse", "HEAD"]) },
            labels: [{ name: ALLOW_MULTIPLE_MIGRATIONS_LABEL }],
          },
        }),
        "utf8",
      );

      const allowedPr = spawnSync(process.execPath, [checkMigrationsScript, "--pr"], {
        cwd: dir,
        env: { ...process.env, GITHUB_EVENT_PATH: eventWithLabel },
        encoding: "utf8",
      });
      expect(allowedPr.status).toBe(0);

      // Editing an existing migration -> still fails even with exemption label
      writeFileSync(
        join(dir, DEFAULT_MIGRATIONS_DIR, "0000_initial.sql"),
        "-- altered historical migration\nSELECT 1;\n",
        "utf8",
      );
      git(["add", "."]);
      git(["commit", "-m", "fix: mutate old migration"]);

      const mutatedErrors = runMigrationCheck({
        cwd: dir,
        baseRef: baseSha,
        allowMultiple: true,
      });
      expect(mutatedErrors.some((e) => e.includes("0000_initial.sql"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
