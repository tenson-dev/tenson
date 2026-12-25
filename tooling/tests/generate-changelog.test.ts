import { describe, expect, it } from "vitest";

import {
  generateChangelogMarkdown,
  updateUnreleasedChangelog,
  type GitCommitRecord,
} from "../generate-changelog";

const REPO_URL = "https://github.com/tenson-dev/tenson";

const SAMPLE_COMMITS: GitCommitRecord[] = [
  {
    sha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    subject: "feat(api)!: replace offset pagination with keyset cursor (#101)",
    body: "",
  },
  {
    sha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    subject: "feat(knowledge): add multilingual full-text search (#77)",
    body: "",
  },
  {
    sha: "3333333ccccccccccccccccccccccccccccccccc",
    subject: "fix(admin): defer attachment queue refresh via microtask",
    body: "",
  },
  {
    sha: "4444444ddddddddddddddddddddddddddddddddd",
    subject: "refactor(core): add declarative export and translation registries (#37)",
    body: "",
  },
  {
    sha: "5555555eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    subject: "perf(db): index audit log created_at descending (#82)",
    body: "",
  },
  {
    sha: "6666666fffffffffffffffffffffffffffffffff",
    subject: "chore(deps): bump runtime-minor-patch group (#68)",
    body: "",
  },
  {
    sha: "7777777000000000000000000000000000000000",
    subject: "docs(adr): add ADR-0037 (#90)",
    body: "",
  },
  {
    sha: "8888888999999999999999999999999999999999",
    subject: "chore(auth): drop deprecated cookie fallback (#102)",
    body: "BREAKING CHANGE: sessions created before v0.1.0 must sign in again",
  },
];

describe("Changelog generation from Conventional Commits", () => {
  it("groups breaking changes, features, changes, and fixes while hiding maintenance commits by default", () => {
    const markdown = generateChangelogMarkdown({
      commits: SAMPLE_COMMITS,
      repoUrl: `${REPO_URL}.git`,
    });

    expect(markdown).toBe(
      [
        "### Breaking Changes",
        "",
        `- **api**: replace offset pagination with keyset cursor ([#101](${REPO_URL}/pull/101))`,
        `- **auth**: drop deprecated cookie fallback — sessions created before v0.1.0 must sign in again ([#102](${REPO_URL}/pull/102))`,
        "",
        "### Added",
        "",
        `- **knowledge**: add multilingual full-text search ([#77](${REPO_URL}/pull/77))`,
        "",
        "### Changed",
        "",
        `- **core**: add declarative export and translation registries ([#37](${REPO_URL}/pull/37))`,
        `- **db**: index audit log created_at descending ([#82](${REPO_URL}/pull/82))`,
        "",
        "### Fixed",
        "",
        `- **admin**: defer attachment queue refresh via microtask ([\`3333333\`](${REPO_URL}/commit/3333333ccccccccccccccccccccccccccccccccc))`,
        "",
      ].join("\n"),
    );
  });

  it("includes maintenance and legacy commits under Maintenance when includeAll is enabled", () => {
    const markdown = generateChangelogMarkdown({
      commits: [
        ...SAMPLE_COMMITS.slice(5, 7),
        {
          sha: "9999999111111111111111111111111111111111",
          subject: "Initial legacy commit without type",
          body: "",
        },
      ],
      repoUrl: REPO_URL,
      includeAll: true,
    });

    expect(markdown).toContain("### Maintenance");
    expect(markdown).toContain(
      `- **deps**: bump runtime-minor-patch group ([#68](${REPO_URL}/pull/68))`,
    );
    expect(markdown).toContain(`- **adr**: add ADR-0037 ([#90](${REPO_URL}/pull/90))`);
    expect(markdown).toContain(
      `- Initial legacy commit without type ([\`9999999\`](${REPO_URL}/commit/9999999111111111111111111111111111111111))`,
    );
  });

  it("replaces the Unreleased section cleanly without disturbing released versions", () => {
    const existing = [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "### Added",
      "",
      "- Old draft entry",
      "",
      "## [0.1.0] - 2026-12-25",
      "",
      "### Added",
      "",
      "- Baseline release.",
      "",
    ].join("\n");

    const updated = updateUnreleasedChangelog(
      existing,
      "### Fixed\n\n- **api**: fix timeout ([#12](https://github.com/tenson-dev/tenson/pull/12))\n",
    );

    expect(updated).toBe(
      [
        "# Changelog",
        "",
        "## [Unreleased]",
        "",
        "### Fixed",
        "",
        "- **api**: fix timeout ([#12](https://github.com/tenson-dev/tenson/pull/12))",
        "",
        "## [0.1.0] - 2026-12-25",
        "",
        "### Added",
        "",
        "- Baseline release.",
        "",
      ].join("\n"),
    );
  });
});
