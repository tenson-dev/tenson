import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const types = [
  "feat",
  "fix",
  "refactor",
  "perf",
  "docs",
  "test",
  "build",
  "ci",
  "chore",
  "style",
  "revert",
  "hotfix",
  "release",
];

const FORK_DEFAULT_BRANCHES = new Set(["main", "master", "develop"]);
const GITHUB_WEB_PATCH_BRANCH_RE = /^patch-\d+$/u;
const SINGLE_SEGMENT_FORK_BRANCH_RE = /^[a-z0-9][a-z0-9._-]*$/iu;
const DEPENDABOT_BRANCH_RE = /^dependabot\/[a-z0-9._-]+(?:\/[a-z0-9._-]+)+$/iu;

export interface BranchCheckOptions {
  isExternalFork?: boolean;
}

interface PullRequestRepoRef {
  fork?: boolean;
  full_name?: string;
}

interface PullRequestEventPayload {
  pull_request?: {
    head?: {
      repo?: PullRequestRepoRef | null;
    };
    base?: {
      repo?: PullRequestRepoRef | null;
    };
  };
}

export function isExternalForkEvent(
  payload: PullRequestEventPayload | null | undefined,
  repository?: string,
): boolean {
  const headRepo = payload?.pull_request?.head?.repo;
  if (!headRepo) return false;

  const targetRepo = payload?.pull_request?.base?.repo?.full_name ?? repository;
  if (headRepo.full_name && targetRepo) {
    return headRepo.full_name.toLowerCase() !== targetRepo.toLowerCase();
  }

  return headRepo.fork === true;
}

export function isExternalForkPullRequest(env: NodeJS.ProcessEnv = process.env): boolean {
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath || !existsSync(eventPath)) return false;
  try {
    const payload = JSON.parse(readFileSync(eventPath, "utf8")) as PullRequestEventPayload;
    return isExternalForkEvent(payload, env.GITHUB_REPOSITORY);
  } catch {
    return false;
  }
}

export function currentBranch(env: NodeJS.ProcessEnv = process.env) {
  // PR 检出的是合并引用，分支名以来源分支为准。分离 HEAD 时本地没有分支可校验。
  return (
    env.GITHUB_HEAD_REF ||
    env.GITHUB_REF_NAME ||
    execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
  );
}

export function branchNameError(branch: string, options: BranchCheckOptions = {}) {
  if (branch === "main" || branch === "develop") return;

  if (!branch.includes("..") && DEPENDABOT_BRANCH_RE.test(branch)) {
    return;
  }

  if (options.isExternalFork) {
    if (
      FORK_DEFAULT_BRANCHES.has(branch) ||
      GITHUB_WEB_PATCH_BRANCH_RE.test(branch) ||
      SINGLE_SEGMENT_FORK_BRANCH_RE.test(branch)
    ) {
      return;
    }
  }

  const [type, description, ...rest] = branch.split("/");
  if (type && types.includes(type) && description && !/\s/u.test(description) && !rest.length) {
    return;
  }

  return (
    `分支 ${branch} 请使用 <类型>/<简短描述>，允许类型为 ${types.join("、")}。` +
    ` (Branch "${branch}" must follow <type>/<short-description> using one of: ${types.join(", ")}.)`
  );
}

export function currentBranchError(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const branch = currentBranch(env);
  if (!branch) return undefined;
  return branchNameError(branch, { isExternalFork: isExternalForkPullRequest(env) });
}

function check(branch: string, options: BranchCheckOptions = {}) {
  const error = branchNameError(branch, options);
  if (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  const phase = process.argv[2];
  if (!phase) {
    const error = currentBranchError();
    if (error) {
      console.error(error);
      process.exitCode = 1;
    }
  } else if (phase === "prepared") {
    // 仅检查新建的本地分支，不干扰删除旧分支及同步远端引用。
    for (const line of readFileSync(0, "utf8").split("\n")) {
      const branch = /^0+ (?!0+ )\S+ refs\/heads\/(.+)$/u.exec(line)?.[1];
      if (branch) check(branch);
    }
  }
}
