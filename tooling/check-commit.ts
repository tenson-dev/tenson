import { existsSync, readFileSync } from "node:fs";

export const CONVENTIONAL_COMMIT_TYPES = [
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
] as const;

export type ConventionalCommitType = (typeof CONVENTIONAL_COMMIT_TYPES)[number];

export const MAX_HEADER_LENGTH = 120;

const COMMIT_TYPE_SET = new Set<string>(CONVENTIONAL_COMMIT_TYPES);
const HEADER_RE =
  /^(?<type>[a-z]+)(?:\((?<scope>[^()\r\n]*)\))?(?<breaking>!)?:\s(?<description>.+)$/u;
const SCOPE_RE = /^[a-z0-9][a-z0-9._-]*(?:,[a-z0-9][a-z0-9._-]*)*$/u;
const TRAILING_PERIOD_RE = /[.。]$/u;
const TRAILING_PR_RE = /\s+\(#(\d+)\)$/u;
const BREAKING_FOOTER_RE = /^BREAKING[- ]CHANGE:\s*(.+)$/u;
const SCISSORS_RE = /^# -+ >8 -+$/u;

const GIT_AUTO_MESSAGE_PATTERNS = [
  /^Merge (?:branch|remote-tracking branch|pull request|tag) /u,
  /^Merge .+ into /u,
  /^Revert ".+"/u,
  /^(?:fixup|squash|amend)! /u,
] as const;

export interface ParsedConventionalCommit {
  type: ConventionalCommitType;
  scope?: string;
  breaking: boolean;
  description: string;
  header: string;
  prNumber?: number;
  breakingNotes: string[];
}

export interface CommitCheckOptions {
  allowGitAutoMessages?: boolean;
  maxLength?: number;
}

interface PullRequestTitlePayload {
  pull_request?: {
    title?: string;
  };
}

export function extractCommitHeaderAndBody(rawMessage: string): { header: string; body: string } {
  const normalized = rawMessage.replace(/\r\n?/gu, "\n");
  const lines: string[] = [];

  for (const line of normalized.split("\n")) {
    if (SCISSORS_RE.test(line)) {
      break;
    }
    if (line.startsWith("#")) {
      continue;
    }
    lines.push(line);
  }

  const firstContentIndex = lines.findIndex((line) => line.trim().length > 0);
  if (firstContentIndex === -1) {
    return { header: "", body: "" };
  }

  const header = lines[firstContentIndex]!.trimEnd();
  const body = lines
    .slice(firstContentIndex + 1)
    .join("\n")
    .trim();
  return { header, body };
}

export function isAllowedGitAutoMessage(header: string): boolean {
  return GIT_AUTO_MESSAGE_PATTERNS.some((pattern) => pattern.test(header));
}

function extractBreakingNotes(body: string): string[] {
  if (!body) return [];
  const notes: string[] = [];
  for (const line of body.replace(/\r\n?/gu, "\n").split("\n")) {
    const match = BREAKING_FOOTER_RE.exec(line.trim());
    if (match?.[1]) {
      notes.push(match[1].trim());
    }
  }
  return notes;
}

export function parseConventionalCommit(
  header: string,
  body = "",
): ParsedConventionalCommit | null {
  const match = HEADER_RE.exec(header);
  if (!match?.groups) return null;

  const rawType = match.groups.type ?? "";
  if (!COMMIT_TYPE_SET.has(rawType)) return null;

  const scope = match.groups.scope;
  if (scope !== undefined && !SCOPE_RE.test(scope)) return null;

  const rawDescription = match.groups.description ?? "";
  if (!rawDescription || /^\s/u.test(rawDescription) || TRAILING_PERIOD_RE.test(rawDescription)) {
    return null;
  }

  const prMatch = TRAILING_PR_RE.exec(rawDescription);
  const prNumber = prMatch?.[1] ? Number.parseInt(prMatch[1], 10) : undefined;
  const breakingNotes = extractBreakingNotes(body);

  return {
    type: rawType as ConventionalCommitType,
    ...(scope ? { scope } : {}),
    breaking: Boolean(match.groups.breaking) || breakingNotes.length > 0,
    description: rawDescription,
    header,
    ...(prNumber !== undefined ? { prNumber } : {}),
    breakingNotes,
  };
}

function formatGuidance(labelZh: string, labelEn: string, detailZh: string, detailEn: string) {
  const allowed = CONVENTIONAL_COMMIT_TYPES.join(", ");
  return (
    `${labelZh}不符合 Conventional Commits 规范（${detailZh}）。` +
    `请使用 <type>(<scope>): <description>（如 feat(api): add cursor pagination 或 feat(api)!: ...），允许类型为 ${CONVENTIONAL_COMMIT_TYPES.join("、")}。` +
    ` (${labelEn} must follow Conventional Commits (${detailEn}): <type>(<scope>): <description>; allowed types: ${allowed}.)`
  );
}

export function commitMessageError(
  rawMessage: string,
  options: CommitCheckOptions = {},
): string | undefined {
  const maxLength = options.maxLength ?? MAX_HEADER_LENGTH;
  const { header, body } = extractCommitHeaderAndBody(rawMessage);

  if (!header) {
    return formatGuidance("提交信息", "Commit message", "首行不能为空", "subject cannot be empty");
  }

  if (options.allowGitAutoMessages && isAllowedGitAutoMessage(header)) {
    return undefined;
  }

  if (header.length > maxLength) {
    return formatGuidance(
      `提交信息首行（${header.length} 字符）`,
      `Commit subject (${header.length} chars)`,
      `超过 ${maxLength} 字符上限`,
      `exceeds ${maxLength} characters`,
    );
  }

  const match = HEADER_RE.exec(header);
  if (!match?.groups) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      "缺少合法的 <type>: <description> 前缀或冒号后缺少单个空格",
      "missing valid <type>: <description> prefix or space after colon",
    );
  }

  const rawType = match.groups.type ?? "";
  if (!COMMIT_TYPE_SET.has(rawType)) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      `不支持的类型 "${rawType}"`,
      `unsupported type "${rawType}"`,
    );
  }

  const scope = match.groups.scope;
  if (scope !== undefined && !SCOPE_RE.test(scope)) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      `scope "${scope}" 须为非空小写标识符（可用逗号分隔）`,
      `scope "${scope}" must be lowercase identifiers (comma-separated allowed)`,
    );
  }

  const description = match.groups.description ?? "";
  if (/^\s/u.test(description)) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      "冒号后仅保留一个空格",
      "use a single space after colon",
    );
  }

  if (TRAILING_PERIOD_RE.test(description)) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      "描述末尾不要加句号",
      "description must not end with a period",
    );
  }

  // Re-verify with parser to keep validation and parsing invariants aligned.
  if (!parseConventionalCommit(header, body)) {
    return formatGuidance(
      `提交信息 "${header}"`,
      `Commit "${header}"`,
      "格式无效",
      "invalid format",
    );
  }

  return undefined;
}

export function prTitleError(
  title: string,
  options: Omit<CommitCheckOptions, "allowGitAutoMessages"> = {},
): string | undefined {
  const normalized = title.replace(/\r\n?/gu, "\n").trim();
  if (normalized.includes("\n")) {
    return formatGuidance("PR 标题", "PR title", "必须为单行文本", "must be a single line");
  }
  const error = commitMessageError(normalized, { ...options, allowGitAutoMessages: false });
  if (!error) return undefined;
  return error
    .replace(/^提交信息/u, "PR 标题")
    .replace(/\(Commit(?:\s+message|\s+subject)?/u, "(PR title");
}

export function readPrTitleFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (typeof env.PR_TITLE === "string" && env.PR_TITLE.trim().length > 0) {
    return env.PR_TITLE;
  }
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath || !existsSync(eventPath)) return undefined;
  try {
    const payload = JSON.parse(readFileSync(eventPath, "utf8")) as PullRequestTitlePayload;
    return payload.pull_request?.title;
  } catch {
    return undefined;
  }
}

if (import.meta.main) {
  const [arg1, arg2] = process.argv.slice(2);

  if (arg1 === "--pr-title") {
    const title = readPrTitleFromEnv();
    if (!title) {
      console.error(
        "未检测到 PR 标题（请设置 PR_TITLE 或 GITHUB_EVENT_PATH）。(Missing PR title: set PR_TITLE or GITHUB_EVENT_PATH.)",
      );
      process.exitCode = 1;
    } else {
      const error = prTitleError(title);
      if (error) {
        console.error(error);
        process.exitCode = 1;
      }
    }
  } else if (arg1 === "--title") {
    const error = prTitleError(arg2 ?? "");
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
  } else if (arg1) {
    const rawMessage = readFileSync(arg1, "utf8");
    const error = commitMessageError(rawMessage, { allowGitAutoMessages: true });
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
  } else {
    console.error(
      "用法: node tooling/check-commit.ts <commit-msg-file> | --pr-title | --title <text>",
    );
    process.exitCode = 1;
  }
}
