import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CONVENTIONAL_COMMIT_TYPES,
  MAX_HEADER_LENGTH,
  commitMessageError,
  extractCommitHeaderAndBody,
  parseConventionalCommit,
  prTitleError,
  readPrTitleFromEnv,
} from "../check-commit";

const repoRoot = resolve(import.meta.dirname, "../..");
const checkCommitScript = resolve(repoRoot, "tooling/check-commit.ts");

describe("Conventional Commits & PR title validation", () => {
  it("accepts valid Conventional Commit headers with optional scope, breaking marker, Unicode text, and PR suffix", () => {
    const validMessages = [
      "feat: add cursor pagination",
      "fix(api): prevent duplicate webhook delivery",
      "feat(api,admin)!: require cursor token for audit export",
      "chore(deps): bump the runtime-minor-patch group across 1 directory with 71 updates",
      "ci(deps): bump the github-actions group with 11 updates",
      "build(docker): pin node 24-alpine base digest",
      "docs(adr): add ADR-0037 for squash merge and changelog workflow",
      "feat(knowledge): 支持中文多语言检索和分节索引",
      "revert: revert feat(api) cursor pagination change",
      "feat(knowledge): multilingual FTS, Knowledge Sections, Document Parsers, and centralized Agent Settings (#77)",
    ];

    for (const message of validMessages) {
      expect(commitMessageError(message), message).toBeUndefined();
      expect(prTitleError(message), message).toBeUndefined();
      expect(parseConventionalCommit(message), message).not.toBeNull();
    }

    for (const type of CONVENTIONAL_COMMIT_TYPES) {
      expect(prTitleError(`${type}: sample change`), type).toBeUndefined();
    }
  });

  it("extracts breaking change metadata from both ! syntax and BREAKING CHANGE footers", () => {
    const bangParsed = parseConventionalCommit("feat(api)!: drop legacy export endpoint");
    expect(bangParsed).toMatchObject({
      type: "feat",
      scope: "api",
      breaking: true,
      description: "drop legacy export endpoint",
      breakingNotes: [],
    });

    const footerParsed = parseConventionalCommit(
      "refactor(auth): switch session signing format (#108)",
      "Body details.\n\nBREAKING CHANGE: existing cookies are invalidated on upgrade",
    );
    expect(footerParsed).toMatchObject({
      type: "refactor",
      scope: "auth",
      breaking: true,
      prNumber: 108,
      breakingNotes: ["existing cookies are invalidated on upgrade"],
    });
  });

  it("strips git comment lines and verbose diff scissors when reading commit messages", () => {
    const raw = [
      "# leading comment",
      "fix(admin): restore focus ring on dialog close",
      "",
      "More context for reviewers.",
      "# Please enter the commit message for your changes.",
      "# ------------------------ >8 ------------------------",
      "diff --git a/foo.ts b/foo.ts",
      "+not part of commit body",
    ].join("\n");

    expect(extractCommitHeaderAndBody(raw)).toEqual({
      header: "fix(admin): restore focus ring on dialog close",
      body: "More context for reviewers.",
    });
    expect(commitMessageError(raw, { allowGitAutoMessages: true })).toBeUndefined();
  });

  it("allows git-generated merge, revert, and autosquash messages only in local commit mode", () => {
    for (const autoMsg of [
      "Merge branch 'develop' into main",
      'Revert "feat(api): add cursor pagination (#42)"',
      "fixup! feat(api): add cursor pagination",
      "squash! fix(admin): align toolbar button",
      "amend! docs(readme): update links",
    ]) {
      expect(commitMessageError(autoMsg, { allowGitAutoMessages: true }), autoMsg).toBeUndefined();
      expect(prTitleError(autoMsg), autoMsg).toContain("Conventional Commits");
    }
  });

  it("rejects malformed headers, unsupported types, invalid scopes, trailing periods, multiline PR titles, and overlong subjects", () => {
    const invalidCases = [
      "",
      "update readme",
      "Feat: capitalized type",
      "hotfix(api): branch-only type should be rejected",
      "release: branch-only type should be rejected",
      "feat(): empty scope",
      "feat(API): uppercase scope",
      "feat(api/admin): slash in scope",
      "feat:missing space after colon",
      "feat:  double space after colon",
      "feat(api): trailing period.",
      "feat(api): 中文句号结尾。",
      `feat(api): ${"a".repeat(MAX_HEADER_LENGTH)}`,
    ];

    for (const input of invalidCases) {
      const error = prTitleError(input);
      expect(error, input).toBeDefined();
      expect(error, input).toContain("Conventional Commits");
    }

    expect(prTitleError("feat(api): line one\nline two")).toContain("单行");
  });

  it("reads PR titles from PR_TITLE env or GITHUB_EVENT_PATH and executes cleanly under native Node", () => {
    const dir = mkdtempSync(join(tmpdir(), "check-commit-test-"));
    try {
      const eventPath = join(dir, "pr-event.json");
      writeFileSync(
        eventPath,
        JSON.stringify({
          pull_request: {
            title: "feat(api): enforce conventional PR titles",
          },
        }),
        "utf8",
      );

      expect(readPrTitleFromEnv({ GITHUB_EVENT_PATH: eventPath })).toBe(
        "feat(api): enforce conventional PR titles",
      );
      expect(
        readPrTitleFromEnv({
          PR_TITLE: "fix(ci): override title",
          GITHUB_EVENT_PATH: eventPath,
        }),
      ).toBe("fix(ci): override title");

      const okPr = spawnSync(process.execPath, [checkCommitScript, "--pr-title"], {
        env: { ...process.env, PR_TITLE: "feat(ci): validate conventional PR titles" },
        encoding: "utf8",
      });
      expect(okPr.status).toBe(0);

      const badPr = spawnSync(process.execPath, [checkCommitScript, "--pr-title"], {
        env: { ...process.env, PR_TITLE: "Update stuff" },
        encoding: "utf8",
      });
      expect(badPr.status).toBe(1);
      expect(badPr.stderr).toContain("Conventional Commits");

      const msgFile = join(dir, "COMMIT_EDITMSG");
      writeFileSync(msgFile, "fix(web): repair anchor link\n# comment\n", "utf8");
      const okFile = spawnSync(process.execPath, [checkCommitScript, msgFile], {
        encoding: "utf8",
      });
      expect(okFile.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
