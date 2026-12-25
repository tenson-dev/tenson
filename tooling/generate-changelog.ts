import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseConventionalCommit } from "./check-commit";

export interface GitCommitRecord {
  sha: string;
  subject: string;
  body: string;
}

export interface GenerateChangelogOptions {
  commits: readonly GitCommitRecord[];
  repoUrl?: string;
  includeAll?: boolean;
}

export type ChangelogSection = "Breaking Changes" | "Added" | "Changed" | "Fixed" | "Maintenance";

const SECTION_ORDER: readonly ChangelogSection[] = [
  "Breaking Changes",
  "Added",
  "Changed",
  "Fixed",
  "Maintenance",
];

const TRAILING_PR_RE = /\s+\(#(\d+)\)$/u;
const UNRELEASED_HEADING_RE = /^##[ \t]+\[Unreleased\][ \t]*$/mu;
const VERSION_HEADING_RE = /^##[ \t]+\[[^\]]+\]/mu;

function normalizeRepoUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  return (
    url
      .trim()
      .replace(/\.git$/u, "")
      .replace(/\/+$/u, "") || undefined
  );
}

function readRepoUrlFromPackageJson(rootDir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(resolve(rootDir, "package.json"), "utf8")) as {
      repository?: string | { url?: string };
    };
    const rawUrl = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
    return normalizeRepoUrl(rawUrl);
  } catch {
    return undefined;
  }
}

function classifySection(
  type: string,
  breaking: boolean,
  includeAll: boolean,
): ChangelogSection | null {
  if (breaking) return "Breaking Changes";
  switch (type) {
    case "feat":
      return "Added";
    case "fix":
      return "Fixed";
    case "perf":
    case "refactor":
    case "revert":
      return "Changed";
    case "docs":
    case "style":
    case "test":
    case "build":
    case "ci":
    case "chore":
      return includeAll ? "Maintenance" : null;
    default:
      return includeAll ? "Maintenance" : null;
  }
}

function formatEntryReference(
  sha: string,
  prNumber: number | undefined,
  repoUrl: string | undefined,
): string {
  if (prNumber !== undefined) {
    return repoUrl ? ` ([#${prNumber}](${repoUrl}/pull/${prNumber}))` : ` (#${prNumber})`;
  }
  const shortSha = sha.slice(0, 7);
  if (!shortSha) return "";
  return repoUrl ? ` ([\`${shortSha}\`](${repoUrl}/commit/${sha}))` : ` (\`${shortSha}\`)`;
}

export function generateChangelogMarkdown(options: GenerateChangelogOptions): string {
  const repoUrl = normalizeRepoUrl(options.repoUrl);
  const includeAll = options.includeAll ?? false;
  const buckets = new Map<ChangelogSection, string[]>(
    SECTION_ORDER.map((section) => [section, []]),
  );

  for (const commit of options.commits) {
    const subject = commit.subject.trim();
    if (!subject) continue;

    const parsed = parseConventionalCommit(subject, commit.body);
    if (!parsed) {
      if (!includeAll) continue;
      const prMatch = TRAILING_PR_RE.exec(subject);
      const prNumber = prMatch?.[1] ? Number.parseInt(prMatch[1], 10) : undefined;
      const summary = prMatch ? subject.slice(0, prMatch.index).trim() : subject;
      const ref = formatEntryReference(commit.sha, prNumber, repoUrl);
      buckets.get("Maintenance")!.push(`- ${summary}${ref}`);
      continue;
    }

    const section = classifySection(parsed.type, parsed.breaking, includeAll);
    if (!section) continue;

    const summary = parsed.description.replace(TRAILING_PR_RE, "").trim();
    const prefix = parsed.scope ? `**${parsed.scope}**: ` : "";
    const ref = formatEntryReference(commit.sha, parsed.prNumber, repoUrl);
    const breakingDetail =
      parsed.breaking && parsed.breakingNotes.length > 0
        ? ` — ${parsed.breakingNotes.join("; ")}`
        : "";
    buckets.get(section)!.push(`- ${prefix}${summary}${breakingDetail}${ref}`);
  }

  const renderedSections: string[] = [];
  for (const section of SECTION_ORDER) {
    const entries = buckets.get(section)!;
    if (entries.length === 0) continue;
    renderedSections.push(`### ${section}\n\n${entries.join("\n")}`);
  }

  return renderedSections.length > 0 ? `${renderedSections.join("\n\n")}\n` : "";
}

export function updateUnreleasedChangelog(changelog: string, generatedMarkdown: string): string {
  const unreleasedMatch = UNRELEASED_HEADING_RE.exec(changelog);
  if (!unreleasedMatch || unreleasedMatch.index === undefined) {
    throw new Error("CHANGELOG.md is missing an `## [Unreleased]` heading.");
  }

  const headingEnd = unreleasedMatch.index + unreleasedMatch[0].length;
  const rest = changelog.slice(headingEnd);
  const nextHeadingMatch = VERSION_HEADING_RE.exec(rest);
  const nextHeadingStart =
    nextHeadingMatch?.index !== undefined ? headingEnd + nextHeadingMatch.index : changelog.length;

  const prefix = changelog.slice(0, headingEnd);
  const suffix = changelog.slice(nextHeadingStart);
  const trimmedGenerated = generatedMarkdown.trim();

  if (!trimmedGenerated) {
    return suffix.length > 0 ? `${prefix}\n\n${suffix}` : `${prefix}\n`;
  }

  return suffix.length > 0
    ? `${prefix}\n\n${trimmedGenerated}\n\n${suffix}`
    : `${prefix}\n\n${trimmedGenerated}\n`;
}

export function resolveLatestReleaseTag(toRef: string, cwd: string): string | undefined {
  try {
    const tag = execFileSync(
      "git",
      ["describe", "--tags", "--abbrev=0", "--match", "v*.*.*", toRef],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return tag || undefined;
  } catch {
    return undefined;
  }
}

export function readGitCommits(
  fromRef: string | undefined,
  toRef: string,
  cwd: string,
): GitCommitRecord[] {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  const raw = execFileSync("git", ["log", range, "--no-merges", "--format=%H%x1f%s%x1f%b%x1e"], {
    cwd,
    encoding: "utf8",
  });

  const commits: GitCommitRecord[] = [];
  for (const record of raw.split("\x1e")) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const [sha = "", subject = "", body = ""] = trimmed.split("\x1f");
    if (!subject.trim()) continue;
    commits.push({
      sha: sha.trim(),
      subject: subject.trim(),
      body: body.trim(),
    });
  }
  return commits;
}

interface CliArgs {
  from?: string;
  to: string;
  includeAll: boolean;
  write: boolean;
  changelogPath: string;
  repoUrl?: string;
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  const parsed: CliArgs = {
    to: "HEAD",
    includeAll: false,
    write: false,
    changelogPath: "CHANGELOG.md",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--from") {
      parsed.from = argv[++i];
    } else if (arg === "--to") {
      parsed.to = argv[++i] ?? "HEAD";
    } else if (arg === "--include-all") {
      parsed.includeAll = true;
    } else if (arg === "--write") {
      parsed.write = true;
    } else if (arg === "--changelog") {
      parsed.changelogPath = argv[++i] ?? "CHANGELOG.md";
    } else if (arg === "--repo-url") {
      parsed.repoUrl = argv[++i];
    } else {
      throw new Error(
        `Unknown argument: ${arg}. Usage: pnpm changelog:generate [--from <ref>] [--to <ref>] [--include-all] [--write] [--changelog <path>]`,
      );
    }
  }

  return parsed;
}

if (import.meta.main) {
  const cwd = process.cwd();
  const args = parseCliArgs(process.argv.slice(2));
  const fromRef = args.from ?? resolveLatestReleaseTag(args.to, cwd);
  const commits = readGitCommits(fromRef, args.to, cwd);
  const repoUrl = args.repoUrl ?? readRepoUrlFromPackageJson(cwd);
  const markdown = generateChangelogMarkdown({
    commits,
    repoUrl,
    includeAll: args.includeAll,
  });

  if (args.write) {
    const changelogFile = resolve(cwd, args.changelogPath);
    const current = readFileSync(changelogFile, "utf8");
    const updated = updateUnreleasedChangelog(current, markdown);
    writeFileSync(changelogFile, updated, "utf8");
    const rangeLabel = fromRef ? `${fromRef}..${args.to}` : args.to;
    console.log(`Updated ${args.changelogPath} [Unreleased] from ${rangeLabel}.`);
  } else if (markdown) {
    process.stdout.write(markdown);
  } else {
    const rangeLabel = fromRef ? `${fromRef}..${args.to}` : args.to;
    console.error(`No changelog-eligible commits found in ${rangeLabel}.`);
  }
}
