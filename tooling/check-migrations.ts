import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";

export const DEFAULT_MIGRATIONS_DIR = "packages/db/drizzle";
export const ALLOW_MULTIPLE_MIGRATIONS_LABEL = "allow-multiple-migrations";
export const DEFAULT_MAX_NEW_MIGRATIONS = 1;

export interface MigrationJournalEntry {
  idx: number;
  version?: string;
  when: number;
  tag: string;
  breakpoints?: boolean;
}

export interface MigrationJournal {
  version?: string;
  dialect?: string;
  entries: MigrationJournalEntry[];
}

export interface GitDiffEntry {
  status: string;
  path: string;
  newPath?: string;
}

export interface MigrationDiffValidationInput {
  diffEntries: readonly GitDiffEntry[];
  migrationsDir?: string;
  baseJournal?: MigrationJournal | null;
  headJournal?: MigrationJournal | null;
  allowMultiple?: boolean;
  maxNewMigrations?: number;
}

interface PullRequestMigrationPayload {
  pull_request?: {
    base?: {
      sha?: string;
      ref?: string;
    };
    head?: {
      sha?: string;
    };
    labels?: Array<{
      name?: string;
    }>;
  };
}

export interface PullRequestMigrationContext {
  baseSha?: string;
  headSha?: string;
  labels: string[];
}

const SNAPSHOT_FILE_RE = /^(\d+)_snapshot\.json$/u;

function normalizeRelDir(dir: string): string {
  return dir.replaceAll("\\", "/").replace(/^\.\//u, "").replace(/\/+$/u, "");
}

function padMigrationIdx(idx: number): string {
  return String(idx).padStart(4, "0");
}

function toPosixPath(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

export function parseJournal(raw: string, sourceLabel = "meta/_journal.json"): MigrationJournal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${sourceLabel} 不是合法 JSON (${sourceLabel} is not valid JSON): ${message}`);
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    !Array.isArray((parsed as { entries?: unknown }).entries)
  ) {
    throw new Error(
      `${sourceLabel} 缺少合法的 entries 数组 (${sourceLabel} must contain an entries array).`,
    );
  }

  const rawEntries = (parsed as { entries: unknown[] }).entries;
  const entries: MigrationJournalEntry[] = [];
  for (let i = 0; i < rawEntries.length; i += 1) {
    const item = rawEntries[i];
    if (!item || typeof item !== "object") {
      throw new Error(
        `${sourceLabel} 的 entries[${i}] 不是对象 (${sourceLabel} entries[${i}] must be an object).`,
      );
    }
    const candidate = item as Record<string, unknown>;
    if (
      typeof candidate.idx !== "number" ||
      !Number.isInteger(candidate.idx) ||
      candidate.idx < 0
    ) {
      throw new Error(
        `${sourceLabel} 的 entries[${i}].idx 必须为非负整数 (${sourceLabel} entries[${i}].idx must be a non-negative integer).`,
      );
    }
    if (typeof candidate.tag !== "string" || candidate.tag.trim().length === 0) {
      throw new Error(
        `${sourceLabel} 的 entries[${i}].tag 必须为非空字符串 (${sourceLabel} entries[${i}].tag must be a non-empty string).`,
      );
    }
    if (
      typeof candidate.when !== "number" ||
      !Number.isSafeInteger(candidate.when) ||
      candidate.when <= 0
    ) {
      throw new Error(
        `${sourceLabel} 的 entries[${i}].when 必须为正整数时间戳 (${sourceLabel} entries[${i}].when must be a positive integer timestamp).`,
      );
    }
    entries.push({
      idx: candidate.idx,
      tag: candidate.tag,
      when: candidate.when,
      ...(typeof candidate.version === "string" ? { version: candidate.version } : {}),
      ...(typeof candidate.breakpoints === "boolean" ? { breakpoints: candidate.breakpoints } : {}),
    });
  }

  const obj = parsed as Record<string, unknown>;
  return {
    ...(typeof obj.version === "string" ? { version: obj.version } : {}),
    ...(typeof obj.dialect === "string" ? { dialect: obj.dialect } : {}),
    entries,
  };
}

export function validateMigrationDirectory(migrationsDirAbs: string): string[] {
  const errors: string[] = [];
  const metaDirAbs = resolve(migrationsDirAbs, "meta");
  const journalPathAbs = resolve(metaDirAbs, "_journal.json");

  if (!existsSync(migrationsDirAbs)) {
    return [`迁移目录不存在: ${migrationsDirAbs} (Migrations directory not found).`];
  }
  if (!existsSync(journalPathAbs)) {
    return [`缺少迁移索引文件: ${journalPathAbs} (Missing Drizzle journal meta/_journal.json).`];
  }

  let journal: MigrationJournal;
  try {
    journal = parseJournal(readFileSync(journalPathAbs, "utf8"));
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }

  const seenTags = new Set<string>();
  const expectedSqlFiles = new Set<string>();
  const expectedSnapshots = new Set<string>();

  for (let i = 0; i < journal.entries.length; i += 1) {
    const entry = journal.entries[i]!;
    const expectedPrefix = padMigrationIdx(i);

    if (entry.idx !== i) {
      errors.push(
        `meta/_journal.json 第 ${i} 项的 idx 为 ${entry.idx}，应为连续递增的 ${i}。` +
          ` (Journal entry #${i} has idx=${entry.idx}; expected contiguous idx=${i}.)`,
      );
    }

    if (seenTags.has(entry.tag)) {
      errors.push(
        `meta/_journal.json 存在重复的迁移 tag "${entry.tag}"。 (Duplicate migration tag "${entry.tag}" in meta/_journal.json.)`,
      );
    }
    seenTags.add(entry.tag);

    if (!entry.tag.startsWith(`${expectedPrefix}_`)) {
      errors.push(
        `迁移 tag "${entry.tag}" 的前缀与序号 ${expectedPrefix} 不一致。` +
          ` (Migration tag "${entry.tag}" must start with "${expectedPrefix}_".)`,
      );
    }

    if (i > 0) {
      const prev = journal.entries[i - 1]!;
      if (entry.when <= prev.when) {
        errors.push(
          `迁移 "${entry.tag}" 的 when (${entry.when}) 必须严格大于前一条 "${prev.tag}" 的 when (${prev.when})，否则运行时可能因 created_at 冲突跳过迁移。` +
            ` (Migration "${entry.tag}" timestamp ${entry.when} must be strictly greater than "${prev.tag}" (${prev.when}).)`,
        );
      }
    }

    const sqlFilename = `${entry.tag}.sql`;
    expectedSqlFiles.add(sqlFilename);
    const sqlPath = resolve(migrationsDirAbs, sqlFilename);
    if (!existsSync(sqlPath)) {
      errors.push(
        `meta/_journal.json 引用的迁移文件缺失: ${sqlFilename}。 (Missing SQL file referenced by journal: ${sqlFilename}.)`,
      );
    } else if (readFileSync(sqlPath, "utf8").trim().length === 0) {
      errors.push(
        `迁移文件为空: ${sqlFilename}。 (Migration SQL file cannot be empty: ${sqlFilename}.)`,
      );
    }

    const snapshotFilename = `${expectedPrefix}_snapshot.json`;
    expectedSnapshots.add(snapshotFilename);
    const snapshotPath = resolve(metaDirAbs, snapshotFilename);
    if (!existsSync(snapshotPath)) {
      errors.push(
        `缺少与 "${entry.tag}" 对应的快照文件: meta/${snapshotFilename}。` +
          ` (Missing Drizzle snapshot file for "${entry.tag}": meta/${snapshotFilename}.)`,
      );
    } else {
      try {
        JSON.parse(readFileSync(snapshotPath, "utf8"));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(
          `快照文件 meta/${snapshotFilename} 不是合法 JSON: ${message} (Invalid JSON in meta/${snapshotFilename}).`,
        );
      }
    }
  }

  for (const dirent of readdirSync(migrationsDirAbs, { withFileTypes: true })) {
    if (dirent.isFile() && dirent.name.endsWith(".sql") && !expectedSqlFiles.has(dirent.name)) {
      errors.push(
        `存在未被 meta/_journal.json 登记的孤立迁移脚本: ${dirent.name}。` +
          ` (Orphan migration SQL file not listed in meta/_journal.json: ${dirent.name}.)`,
      );
    }
  }

  if (existsSync(metaDirAbs)) {
    for (const dirent of readdirSync(metaDirAbs, { withFileTypes: true })) {
      if (
        dirent.isFile() &&
        SNAPSHOT_FILE_RE.test(dirent.name) &&
        !expectedSnapshots.has(dirent.name)
      ) {
        errors.push(
          `存在未被 meta/_journal.json 登记的孤立快照文件: meta/${dirent.name}。` +
            ` (Orphan Drizzle snapshot file not matched in meta/_journal.json: meta/${dirent.name}.)`,
        );
      }
    }
  }

  return errors;
}

export function parseGitNameStatus(output: string): GitDiffEntry[] {
  const entries: GitDiffEntry[] = [];
  if (output.includes("\0")) {
    const tokens = output.split("\0");
    for (let i = 0; i < tokens.length;) {
      const status = tokens[i]?.trim();
      if (!status) {
        i += 1;
        continue;
      }
      const code = status[0] ?? "";
      const hasSecondPath = code === "R" || code === "C";
      const path = tokens[i + 1];
      const newPath = hasSecondPath ? tokens[i + 2] : undefined;
      i += hasSecondPath ? 3 : 2;
      if (!path) continue;
      entries.push({
        status,
        path: toPosixPath(path),
        ...(newPath ? { newPath: toPosixPath(newPath) } : {}),
      });
    }
    return entries;
  }

  for (const rawLine of output.replace(/\r\n?/gu, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    const status = parts[0]?.trim();
    const path = parts[1]?.trim();
    const newPath = parts[2]?.trim();
    if (!status || !path) continue;
    entries.push({
      status,
      path: toPosixPath(path),
      ...(newPath ? { newPath: toPosixPath(newPath) } : {}),
    });
  }
  return entries;
}

function isTopLevelSql(relPath: string): boolean {
  return !relPath.includes("/") && relPath.endsWith(".sql");
}

function isSnapshotFile(relPath: string): boolean {
  if (!relPath.startsWith("meta/")) return false;
  const filename = relPath.slice("meta/".length);
  return !filename.includes("/") && SNAPSHOT_FILE_RE.test(filename);
}

function formatMultipleMigrationsGuidance(
  addedSqlFiles: readonly string[],
  maxNewMigrations: number,
  migrationsDir: string,
): string {
  const fileList = addedSqlFiles.map((file) => `  - ${file}`).join("\n");
  return [
    `单个 PR 默认至多新增 ${maxNewMigrations} 个数据库迁移脚本，当前新增了 ${addedSqlFiles.length} 个：`,
    fileList,
    `请合并前将本分支开发过程中产生的多个迁移脚本收拢为 1 个：`,
    `  1. 删除本分支新增的 ${migrationsDir}/*.sql 与 ${migrationsDir}/meta/*_snapshot.json，并还原 ${migrationsDir}/meta/_journal.json 到目标分支状态；`,
    `  2. 执行 \`pnpm db:generate\` 基于最终 schema 重新生成单个迁移脚本；`,
    `  3. 执行 \`pnpm db:check && pnpm --filter @tenson/db test\` 验证。`,
    `如因 PostgreSQL 事务边界（如普通 DDL 与 CREATE/DROP INDEX CONCURRENTLY 分离，或 ALTER TYPE ... ADD VALUE 后数据回填）确实需要拆分为多个脚本，请在 PR 描述说明原因并由维护者添加标签 \`${ALLOW_MULTIPLE_MIGRATIONS_LABEL}\`。`,
    `(A PR may add at most ${maxNewMigrations} database migration file by default; found ${addedSqlFiles.length}. Fold iterative branch migrations back into a single migration with \`pnpm db:generate\`, or request the \`${ALLOW_MULTIPLE_MIGRATIONS_LABEL}\` PR label when PostgreSQL transaction boundaries such as CONCURRENTLY index DDL require separate files.)`,
  ].join("\n");
}

export function evaluateMigrationDiff(input: MigrationDiffValidationInput): string[] {
  const migrationsDir = normalizeRelDir(input.migrationsDir ?? DEFAULT_MIGRATIONS_DIR);
  const prefix = `${migrationsDir}/`;
  const maxNewMigrations = input.maxNewMigrations ?? DEFAULT_MAX_NEW_MIGRATIONS;
  const allowMultiple = input.allowMultiple ?? false;

  const errors: string[] = [];
  const mutatedHistoricalFiles: string[] = [];
  const addedSqlFiles: string[] = [];

  for (const entry of input.diffEntries) {
    const code = entry.status[0] ?? "";
    const inDir = entry.path.startsWith(prefix);
    const newPathInDir = entry.newPath?.startsWith(prefix) ?? false;
    if (!inDir && !newPathInDir) continue;

    if (inDir) {
      const rel = entry.path.slice(prefix.length);
      if (isTopLevelSql(rel) || isSnapshotFile(rel)) {
        if (code === "A") {
          if (isTopLevelSql(rel)) {
            addedSqlFiles.push(entry.path);
          }
        } else if (code === "C") {
          if (entry.newPath && newPathInDir) {
            const targetRel = entry.newPath.slice(prefix.length);
            if (isTopLevelSql(targetRel)) {
              addedSqlFiles.push(entry.newPath);
            }
          }
        } else {
          mutatedHistoricalFiles.push(`${entry.status}\t${entry.path}`);
        }
      } else if (rel === "meta/_journal.json" && code !== "M" && code !== "A") {
        mutatedHistoricalFiles.push(`${entry.status}\t${entry.path}`);
      }
    } else if (entry.newPath && newPathInDir && (code === "R" || code === "C")) {
      const targetRel = entry.newPath.slice(prefix.length);
      if (isTopLevelSql(targetRel)) {
        addedSqlFiles.push(entry.newPath);
      }
    }
  }

  if (mutatedHistoricalFiles.length > 0) {
    const detail = mutatedHistoricalFiles.map((item) => `  - ${item}`).join("\n");
    errors.push(
      [
        `禁止修改、重命名或删除目标分支已存在的历史迁移文件与快照（历史迁移不可变）：`,
        detail,
        `请还原上述历史文件，仅通过新增单个迁移脚本表达本次 schema 变更。`,
        `(Historical migrations and snapshots on the target branch are immutable and must not be modified, renamed, or deleted. Revert these changes and add a new migration instead.)`,
      ].join("\n"),
    );
  }

  if (input.baseJournal && input.headJournal) {
    const baseEntries = input.baseJournal.entries;
    const headEntries = input.headJournal.entries;
    if (headEntries.length < baseEntries.length) {
      errors.push(
        `meta/_journal.json 移除了目标分支已有的迁移记录（目标分支 ${baseEntries.length} 条，当前 ${headEntries.length} 条）。` +
          ` (meta/_journal.json must be append-only; target branch has ${baseEntries.length} entries but HEAD has ${headEntries.length}.)`,
      );
    } else {
      for (let i = 0; i < baseEntries.length; i += 1) {
        const baseEntry = baseEntries[i]!;
        const headEntry = headEntries[i]!;
        if (
          baseEntry.idx !== headEntry.idx ||
          baseEntry.tag !== headEntry.tag ||
          baseEntry.when !== headEntry.when ||
          baseEntry.version !== headEntry.version ||
          baseEntry.breakpoints !== headEntry.breakpoints
        ) {
          errors.push(
            `meta/_journal.json 第 ${i} 条历史记录被篡改（目标分支: idx=${baseEntry.idx}, tag="${baseEntry.tag}", when=${baseEntry.when}, version="${baseEntry.version ?? ""}", breakpoints=${String(baseEntry.breakpoints)}；当前: idx=${headEntry.idx}, tag="${headEntry.tag}", when=${headEntry.when}, version="${headEntry.version ?? ""}", breakpoints=${String(headEntry.breakpoints)}）。` +
              ` (Historical journal entry #${i} was mutated; existing entries in meta/_journal.json are immutable.)`,
          );
        }
      }
    }
  }

  if (addedSqlFiles.length > maxNewMigrations && !allowMultiple) {
    errors.push(formatMultipleMigrationsGuidance(addedSqlFiles, maxNewMigrations, migrationsDir));
  }

  return errors;
}

export function readPullRequestMigrationContext(
  env: NodeJS.ProcessEnv = process.env,
): PullRequestMigrationContext {
  const labels = new Set<string>();
  if (typeof env.PR_LABELS === "string" && env.PR_LABELS.trim().length > 0) {
    for (const raw of env.PR_LABELS.split(",")) {
      const trimmed = raw.trim();
      if (trimmed) labels.add(trimmed);
    }
  }

  let baseSha = env.PR_BASE_SHA?.trim() || undefined;
  let headSha = env.PR_HEAD_SHA?.trim() || undefined;

  const eventPath = env.GITHUB_EVENT_PATH;
  if (eventPath && existsSync(eventPath)) {
    try {
      const payload = JSON.parse(readFileSync(eventPath, "utf8")) as PullRequestMigrationPayload;
      baseSha ??= payload.pull_request?.base?.sha?.trim() || undefined;
      headSha ??= payload.pull_request?.head?.sha?.trim() || undefined;
      for (const label of payload.pull_request?.labels ?? []) {
        const name = label.name?.trim();
        if (name) labels.add(name);
      }
    } catch {
      // Ignore malformed event files; caller validates whether baseSha was resolved.
    }
  }

  if (!baseSha && env.GITHUB_BASE_REF?.trim()) {
    baseSha = `origin/${env.GITHUB_BASE_REF.trim()}`;
  }

  return {
    ...(baseSha ? { baseSha } : {}),
    ...(headSha ? { headSha } : {}),
    labels: [...labels],
  };
}

function runGit(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function tryReadGitFile(ref: string, relPath: string, cwd: string): string | null {
  try {
    return runGit(["show", `${ref}:${relPath}`], cwd);
  } catch {
    return null;
  }
}

export interface RunMigrationCheckOptions {
  cwd?: string;
  migrationsDir?: string;
  baseRef?: string;
  headRef?: string;
  allowMultiple?: boolean;
  maxNewMigrations?: number;
}

export function runMigrationCheck(options: RunMigrationCheckOptions = {}): string[] {
  const cwd = options.cwd ?? process.cwd();
  const migrationsDir = normalizeRelDir(options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR);
  const migrationsDirAbs = resolve(cwd, migrationsDir);

  const errors = validateMigrationDirectory(migrationsDirAbs);

  if (options.baseRef) {
    const headRef = options.headRef ?? "HEAD";
    let mergeBase: string;
    try {
      mergeBase = runGit(["merge-base", options.baseRef, headRef], cwd).trim();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        `无法计算 ${options.baseRef} 与 ${headRef} 的 merge-base，请确保已拉取足够 Git 历史（CI 中 checkout 需配置 fetch-depth: 0）。` +
          ` (Failed to compute git merge-base between "${options.baseRef}" and "${headRef}": ${message})`,
      );
      return errors;
    }

    const diffOutput = runGit(
      ["diff", "-z", "--name-status", "--no-renames", mergeBase, headRef, "--", migrationsDir],
      cwd,
    );
    const diffEntries = parseGitNameStatus(diffOutput);

    const journalRelPath = posix.join(migrationsDir, "meta", "_journal.json");
    const baseJournalRaw = tryReadGitFile(mergeBase, journalRelPath, cwd);
    const headJournalRaw = tryReadGitFile(headRef, journalRelPath, cwd);

    let baseJournal: MigrationJournal | null = null;
    let headJournal: MigrationJournal | null = null;
    if (baseJournalRaw) {
      try {
        baseJournal = parseJournal(baseJournalRaw, `${mergeBase}:${journalRelPath}`);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (headJournalRaw) {
      try {
        headJournal = parseJournal(headJournalRaw, `${headRef}:${journalRelPath}`);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    errors.push(
      ...evaluateMigrationDiff({
        diffEntries,
        migrationsDir,
        baseJournal,
        headJournal,
        allowMultiple: options.allowMultiple,
        maxNewMigrations: options.maxNewMigrations,
      }),
    );
  }

  return errors;
}

interface ParsedCliArgs {
  prMode: boolean;
  baseRef?: string;
  headRef?: string;
  allowMultiple: boolean;
  migrationsDir: string;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const result: ParsedCliArgs = {
    prMode: false,
    allowMultiple: false,
    migrationsDir: DEFAULT_MIGRATIONS_DIR,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--pr") {
      result.prMode = true;
    } else if (arg === "--allow-multiple") {
      result.allowMultiple = true;
    } else if (arg === "--base" && argv[i + 1]) {
      result.baseRef = argv[++i];
    } else if (arg === "--head" && argv[i + 1]) {
      result.headRef = argv[++i];
    } else if (arg === "--dir" && argv[i + 1]) {
      result.migrationsDir = argv[++i]!;
    } else {
      throw new Error(
        `未知参数 "${arg}"。用法: node tooling/check-migrations.ts [--pr | --base <ref> [--head <ref>]] [--allow-multiple] [--dir <path>]`,
      );
    }
  }

  return result;
}

if (import.meta.main) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    let baseRef = cli.baseRef;
    let allowMultiple = cli.allowMultiple;

    if (cli.prMode) {
      const pr = readPullRequestMigrationContext();
      baseRef ??= pr.baseSha;
      allowMultiple =
        allowMultiple ||
        pr.labels.some(
          (label) => label.toLowerCase() === ALLOW_MULTIPLE_MIGRATIONS_LABEL.toLowerCase(),
        );
      if (!baseRef) {
        console.error(
          "未检测到 PR 目标基准提交（请设置 PR_BASE_SHA、GITHUB_EVENT_PATH 或 GITHUB_BASE_REF）。" +
            " (Missing PR base ref: set PR_BASE_SHA, GITHUB_EVENT_PATH, or GITHUB_BASE_REF.)",
        );
        process.exitCode = 1;
      }
    }

    if (process.exitCode !== 1) {
      const errors = runMigrationCheck({
        migrationsDir: cli.migrationsDir,
        ...(baseRef ? { baseRef } : {}),
        ...(cli.headRef ? { headRef: cli.headRef } : {}),
        allowMultiple,
      });

      if (errors.length > 0) {
        console.error(errors.join("\n\n"));
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
