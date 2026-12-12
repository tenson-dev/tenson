import { expect, it } from "vitest";

import { branchNameError, currentBranch } from "../../tooling/check-branch";

it("checks the current task branch, including a branch renamed since the last commit", () => {
  const branch = currentBranch();
  if (branch) expect(branchNameError(branch)).toBeUndefined();
});

it("accepts the two long-lived branches and task branches named by work type", () => {
  for (const branch of ["main", "develop", "feat/edit", "refactor/user-list", "release/1.2.0"]) {
    expect(branchNameError(branch)).toBeUndefined();
  }
});

it("rejects agent prefixes, unknown work types and missing or nested descriptions", () => {
  for (const branch of [
    "codex/edit",
    "assistant/feat/edit",
    "other/edit",
    "feature",
    "fix/",
    "docs/a/b",
  ]) {
    expect(branchNameError(branch)).toContain("<类型>/<简短描述>");
  }
});
