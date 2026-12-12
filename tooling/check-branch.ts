import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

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

export function currentBranch() {
  // PR 检出的是合并引用，分支名以来源分支为准。分离 HEAD 时本地没有分支可校验。
  return (
    process.env.GITHUB_HEAD_REF ||
    process.env.GITHUB_REF_NAME ||
    execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
  );
}

export function branchNameError(branch: string) {
  if (branch === "main" || branch === "develop") return;
  const [type, description, ...rest] = branch.split("/");
  if (type && types.includes(type) && description && !/\s/u.test(description) && !rest.length)
    return;
  return `分支 ${branch} 请使用 <类型>/<简短描述>，允许类型为 ${types.join("、")}。`;
}

function check(branch: string) {
  const error = branchNameError(branch);
  if (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  const phase = process.argv[2];
  if (!phase) {
    const branch = currentBranch();
    if (branch) check(branch);
  } else if (phase === "prepared") {
    // 仅检查新建的本地分支，不干扰删除旧分支及同步远端引用。
    for (const line of readFileSync(0, "utf8").split("\n")) {
      const branch = /^0+ (?!0+ )\S+ refs\/heads\/(.+)$/u.exec(line)?.[1];
      if (branch) check(branch);
    }
  }
}
