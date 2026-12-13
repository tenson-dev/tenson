import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  branchNameError,
  currentBranchError,
  isExternalForkEvent,
} from "../../tooling/check-branch";

it("checks the current task branch using the same external-fork event logic as the CLI", () => {
  expect(currentBranchError()).toBeUndefined();
});

it("accepts the two long-lived branches, Dependabot branches, and task branches named by work type", () => {
  for (const branch of [
    "main",
    "develop",
    "feat/edit",
    "refactor/user-list",
    "release/1.2.0",
    "dependabot/npm_and_yarn/lodash-4.17.21",
    "dependabot/github_actions/actions/checkout-4",
  ]) {
    expect(branchNameError(branch)).toBeUndefined();
  }
});

it("rejects agent prefixes, unknown work types, invalid Dependabot paths, and missing or nested descriptions with bilingual guidance", () => {
  for (const branch of [
    "codex/edit",
    "assistant/feat/edit",
    "other/edit",
    "feature",
    "fix/",
    "docs/a/b",
    "patch-1",
    "dependabot/single",
    "dependabot/npm_and_yarn/../bad",
  ]) {
    const error = branchNameError(branch);
    expect(error, branch).toContain("<类型>/<简短描述>");
    expect(error, branch).toContain("<type>/<short-description>");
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

it("distinguishes external fork PRs from same-repo PRs even when the repository itself is a fork", () => {
  expect(
    isExternalForkEvent(
      { pull_request: { head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } } } },
      "huanancaoo/tanstack-admin",
    ),
  ).toBe(true);
  expect(
    isExternalForkEvent(
      {
        pull_request: {
          head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } },
          base: { repo: { fork: true, full_name: "contributor/tanstack-admin" } },
        },
      },
      "contributor/tanstack-admin",
    ),
  ).toBe(false);
  expect(
    isExternalForkEvent(
      { pull_request: { head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } } } },
      "contributor/tanstack-admin",
    ),
  ).toBe(false);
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

it("applies external-fork tolerance consistently via GITHUB_EVENT_PATH while still rejecting same-repo non-conforming branches", () => {
  const dir = mkdtempSync(join(tmpdir(), "branch-check-"));
  try {
    const externalEventPath = join(dir, "external-fork.json");
    writeFileSync(
      externalEventPath,
      JSON.stringify({
        pull_request: {
          head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } },
          base: { repo: { fork: false, full_name: "huanancaoo/tanstack-admin" } },
        },
      }),
    );

    expect(
      currentBranchError({
        GITHUB_EVENT_PATH: externalEventPath,
        GITHUB_REPOSITORY: "huanancaoo/tanstack-admin",
        GITHUB_HEAD_REF: "patch-1",
      }),
    ).toBeUndefined();

    expect(
      currentBranchError({
        GITHUB_EVENT_PATH: externalEventPath,
        GITHUB_REPOSITORY: "huanancaoo/tanstack-admin",
        GITHUB_HEAD_REF: "main",
      }),
    ).toBeUndefined();

    const sameForkRepoEventPath = join(dir, "same-fork-repo.json");
    writeFileSync(
      sameForkRepoEventPath,
      JSON.stringify({
        pull_request: {
          head: { repo: { fork: true, full_name: "contributor/tanstack-admin" } },
          base: { repo: { fork: true, full_name: "contributor/tanstack-admin" } },
        },
      }),
    );

    expect(
      currentBranchError({
        GITHUB_EVENT_PATH: sameForkRepoEventPath,
        GITHUB_REPOSITORY: "contributor/tanstack-admin",
        GITHUB_HEAD_REF: "patch-1",
      }),
    ).toContain("<type>/<short-description>");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
