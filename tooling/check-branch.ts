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

export interface BranchCheckOptions {
  isExternalFork?: boolean;
}

interface PullRequestEventPayload {
  pull_request?: {
    head?: {
      repo?: {
        fork?: boolean;
        full_name?: string;
      } | null;
    };
  };
}

export function isExternalForkEvent(
  payload: PullRequestEventPayload | null | undefined,
  repository?: string,
): boolean {
  const headRepo = payload?.pull_request?.head?.repo;
  if (!headRepo) return false;
  if (headRepo.fork === true) return true;
  if (repository && headRepo.full_name && headRepo.full_name !== repository) return true;
  return false;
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

export function currentBranch() {
  // PR 检出的是合并引用，分支名以来源分支为准。分离 HEAD 时本地没有分支可校验。
  return (
    process.env.GITHUB_HEAD_REF ||
    process.env.GITHUB_REF_NAME ||
    execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
  );
}

export function branchNameError(branch: string, options: BranchCheckOptions = {}) {
  if (branch === "main" || branch === "develop") return;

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
    const branch = currentBranch();
    if (branch) check(branch, { isExternalFork: isExternalForkPullRequest() });
  } else if (phase === "prepared") {
    // 仅检查新建的本地分支，不干扰删除旧分支及同步远端引用。
    for (const line of readFileSync(0, "utf8").split("\n")) {
      const branch = /^0+ (?!0+ )\S+ refs\/heads\/(.+)$/u.exec(line)?.[1];
      if (branch) check(branch);
    }
  }
}
