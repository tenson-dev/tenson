import { expect, it } from "vitest";

import { branchNameError, currentBranch, isExternalForkEvent } from "../../tooling/check-branch";

it("checks the current task branch, including a branch renamed since the last commit", () => {
  const branch = currentBranch();
  if (branch) expect(branchNameError(branch)).toBeUndefined();
});

it("accepts the two long-lived branches and task branches named by work type", () => {
  for (const branch of ["main", "develop", "feat/edit", "refactor/user-list", "release/1.2.0"]) {
    expect(branchNameError(branch)).toBeUndefined();
  }
});

it("rejects agent prefixes, unknown work types and missing or nested descriptions with bilingual guidance", () => {
  for (const branch of [
    "codex/edit",
    "assistant/feat/edit",
    "other/edit",
    "feature",
    "fix/",
    "docs/a/b",
  ]) {
    const error = branchNameError(branch);
    expect(error).toContain("<类型>/<简短描述>");
    expect(error).toContain("<type>/<short-description>");
  }
});

it("tolerates standard default, web-editor patch, and single-segment branches from external fork PRs", () => {
  for (const branch of [
    "main",
    "master",
    "develop",
    "patch-1",
    "patch-42",
    "fix-typo",
    "feat/ok",
  ]) {
    expect(branchNameError(branch, { isExternalFork: true })).toBeUndefined();
  }

  for (const branch of ["codex/edit", "assistant/feat/edit", "docs/a/b"]) {
    expect(branchNameError(branch, { isExternalFork: true })).toContain(
      "<type>/<short-description>",
    );
  }
});

it("detects external fork pull requests from GitHub event payloads", () => {
  expect(
    isExternalForkEvent(
      { pull_request: { head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } } } },
      "huanancaoo/tanstack-admin",
    ),
  ).toBe(true);
  expect(
    isExternalForkEvent(
      { pull_request: { head: { repo: { fork: false, full_name: "other-org/tanstack-admin" } } } },
      "huanancaoo/tanstack-admin",
    ),
  ).toBe(true);
  expect(
    isExternalForkEvent(
      { pull_request: { head: { repo: { fork: false, full_name: "huanancaoo/tanstack-admin" } } } },
      "huanancaoo/tanstack-admin",
    ),
  ).toBe(false);
  expect(isExternalForkEvent(undefined, "huanancaoo/tanstack-admin")).toBe(false);
});
