import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { STRICT_SEMVER_RE, validateReleaseMetadata } from "../../tooling/validate-release";
import { manifests, repoRoot } from "./workspaces";

const REQUIRED_OSS_FILES = [
  "LICENSE",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "CHANGELOG.md",
  ".github/CODEOWNERS",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/dependabot.yml",
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/feature_request.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
] as const;

const FORBIDDEN_TRACKED_DIR_RE =
  /(?:^|\/)(?:\.remember|\.scratch|\.vercel|coverage|playwright-report|test-results)\//u;
const FORBIDDEN_CLAUDE_LOCAL_RE = /(?:^|\/)\.claude\/settings\.local\.json$/u;
const FORBIDDEN_ENV_FILE_RE = /(?:^|\/)\.env(?:\..+)?$/u;
const ALLOWED_ENV_EXAMPLE_RE = /(?:^|\/)\.env(?:\.[^/]+)?\.example$/u;
const LOG_FILE_RE = /\.log$/iu;

const PINNED_ACTION_RE = /^[^@\s]+@[0-9a-f]{40}$/u;

export function findForbiddenTrackedFiles(files: readonly string[]): string[] {
  return files.filter((file) => {
    if (FORBIDDEN_TRACKED_DIR_RE.test(file) || FORBIDDEN_CLAUDE_LOCAL_RE.test(file)) {
      return true;
    }
    if (FORBIDDEN_ENV_FILE_RE.test(file) && !ALLOWED_ENV_EXAMPLE_RE.test(file)) {
      return true;
    }
    if (LOG_FILE_RE.test(file)) {
      return true;
    }
    return false;
  });
}

describe("Open-source baseline and repository hygiene", () => {
  it("ships required open-source governance and GitHub community files", () => {
    for (const file of REQUIRED_OSS_FILES) {
      const absolutePath = resolve(repoRoot, file);
      expect(existsSync(absolutePath), `${file} must exist`).toBe(true);
      expect(
        readFileSync(absolutePath, "utf8").trim().length,
        `${file} must not be empty`,
      ).toBeGreaterThan(0);
    }
  });

  it("keeps package metadata and keywords consistent across the root and every workspace manifest", () => {
    const rootManifest = manifests.find(({ file }) => file === "package.json")?.pkg;
    expect(rootManifest?.license).toBe("MIT");
    expect(rootManifest?.version).toMatch(STRICT_SEMVER_RE);

    for (const { file, dir, pkg } of manifests) {
      expect(pkg.name, `${file} name`).toBe(dir === "." ? "tenson" : `@tenson/${basename(dir)}`);
      expect(pkg.license, `${file} license`).toBe(rootManifest?.license);
      expect(pkg.version, `${file} version`).toBe(rootManifest?.version);
      expect(pkg.description?.trim().length, `${file} description`).toBeGreaterThan(0);
      expect(pkg.author, `${file} author`).toBeDefined();
      expect(pkg.homepage, `${file} homepage`).toMatch(/^https:\/\//u);
      expect(Array.isArray(pkg.keywords) && pkg.keywords.length > 0, `${file} keywords`).toBe(true);
      expect(
        pkg.keywords?.every((kw) => typeof kw === "string" && kw.trim().length > 0),
        `${file} keywords entries`,
      ).toBe(true);

      const bugsUrl = typeof pkg.bugs === "string" ? pkg.bugs : pkg.bugs?.url;
      expect(bugsUrl, `${file} bugs.url`).toMatch(/^https:\/\//u);

      const repoObj = typeof pkg.repository === "string" ? { url: pkg.repository } : pkg.repository;
      expect(repoObj?.url, `${file} repository.url`).toMatch(/^https:\/\/github\.com\//u);
      if (file !== "package.json") {
        expect(repoObj?.directory, `${file} repository.directory`).toBe(dir);
      }
    }
  });

  it("ignores local agent/tooling state and blocks forbidden tracked artifacts including coverage, logs, and .scratch files", () => {
    const gitignore = readFileSync(resolve(repoRoot, ".gitignore"), "utf8");
    for (const entry of [
      ".remember/",
      ".vercel/",
      ".claude/settings.local.json",
      "**/.claude/settings.local.json",
      "coverage/",
      "*.log",
      ".scratch/",
    ]) {
      expect(gitignore).toContain(entry);
    }

    const dockerignore = readFileSync(resolve(repoRoot, ".dockerignore"), "utf8");
    for (const entry of [
      ".remember",
      "**/.remember",
      ".vercel",
      "**/.vercel",
      ".claude",
      "**/.claude",
      "coverage",
      "**/coverage",
      ".env",
      "**/.env",
      ".env.*",
      "**/.env.*",
      "!.env.example",
      "!**/.env.example",
      "*.log",
      "**/*.log",
    ]) {
      expect(dockerignore).toContain(entry);
    }

    expect(
      findForbiddenTrackedFiles([
        ".remember/memory.md",
        "apps/web/.remember/notes.md",
        ".vercel/project.json",
        "apps/web/.vercel/project.json",
        ".claude/settings.local.json",
        "apps/admin/.claude/settings.local.json",
        ".env",
        ".env.local",
        "apps/admin/.env.local",
        "apps/web/.env.production.local",
        ".env.example",
        ".env.production.example",
        "apps/api/.env.example",
        "coverage/summary.json",
        "apps/api/coverage/lcov.info",
        "apps/admin/playwright-report/index.html",
        "apps/api/test-results/sample.json",
        "apps/admin/debug.log",
        ".scratch/private-note.md",
        ".scratch/设计笔记.md",
        ".scratch/my-feature/draft.txt",
        ".scratch/01-foundation-and-openapi-pipeline/spec.md",
        ".scratch/file-attachments/evidence/file-list.png",
        "README.md",
      ]),
    ).toEqual([
      ".remember/memory.md",
      "apps/web/.remember/notes.md",
      ".vercel/project.json",
      "apps/web/.vercel/project.json",
      ".claude/settings.local.json",
      "apps/admin/.claude/settings.local.json",
      ".env",
      ".env.local",
      "apps/admin/.env.local",
      "apps/web/.env.production.local",
      "coverage/summary.json",
      "apps/api/coverage/lcov.info",
      "apps/admin/playwright-report/index.html",
      "apps/api/test-results/sample.json",
      "apps/admin/debug.log",
      ".scratch/private-note.md",
      ".scratch/设计笔记.md",
      ".scratch/my-feature/draft.txt",
      ".scratch/01-foundation-and-openapi-pipeline/spec.md",
      ".scratch/file-attachments/evidence/file-list.png",
    ]);

    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
      .split("\0")
      .filter(Boolean);
    expect(findForbiddenTrackedFiles(tracked)).toEqual([]);
  });

  it.each([
    ["README.md", ".mdx"],
    ["README.en.md", ".en-US.mdx"],
    ["README.ja.md", ".ja-JP.mdx"],
  ])("keeps relative links in %s valid and locale-aligned", (readme, mdxSuffix) => {
    const linkRe = /(?:\[[^\]]+\]\(|(?:href|src)=")(\.\/[^)#"\s]+)/gu;
    const content = readFileSync(resolve(repoRoot, readme), "utf8");
    const matches = [...content.matchAll(linkRe)];
    expect(matches.length).toBeGreaterThan(0);
    for (const [, relPath] of matches) {
      if (!relPath) continue;
      expect(existsSync(resolve(repoRoot, relPath)), `${readme} broken link: ${relPath}`).toBe(
        true,
      );
      if (relPath.endsWith(".mdx")) {
        // Strip the current locale first so links to another translation are checked too.
        const localizedPath = relPath.replace(/(?:\.(?:en-US|ja-JP))?\.mdx$/u, mdxSuffix);
        if (existsSync(resolve(repoRoot, localizedPath))) {
          expect(relPath, `${readme} should link to ${localizedPath}`).toBe(localizedPath);
        }
      }
    }
  });

  it("blocks indexing globally at the production Caddy proxy", () => {
    const caddy = readFileSync(resolve(repoRoot, "docker/caddy/Caddyfile.prod"), "utf8");
    const headers = caddy.match(/^\(edge_security_headers\)\s*\{\s*header\s*\{([^}]*)\}/mu)?.[1];
    expect(headers).toMatch(/^\s*X-Robots-Tag "noindex, nofollow"$/mu);
    expect(caddy).toMatch(/^\{\$APP_DOMAIN\}\s*\{\s*import edge_security_headers$/mu);
  });

  it("allows same-origin Admin dictation through the production Caddy proxy", () => {
    const caddy = readFileSync(resolve(repoRoot, "docker/caddy/Caddyfile.prod"), "utf8");
    expect(caddy).toMatch(
      /^\s*Permissions-Policy "camera=\(\), microphone=\(self\), geolocation=\(\)"$/mu,
    );
  });

  it("ships the Cloudflare Pages Node version and static response headers", () => {
    expect(readFileSync(resolve(repoRoot, ".node-version"), "utf8")).toBe("24\n");
    const headers = readFileSync(resolve(repoRoot, "apps/web/public/_headers"), "utf8");
    expect(headers).toContain("/api/search\n  Content-Type: application/json; charset=utf-8");
    const globalHeaders = headers.split(/^\/\*$/mu)[1]?.split("\n\n")[0];
    expect(globalHeaders).toContain("X-Content-Type-Options: nosniff");
    expect(globalHeaders).toContain("Referrer-Policy: strict-origin-when-cross-origin");
    expect(globalHeaders).toContain("X-Frame-Options: DENY");
  });

  it("declares least-privilege permissions and pins third-party GitHub Actions to commit SHAs", () => {
    const workflows = globSync(".github/workflows/*.yml", { cwd: repoRoot });
    expect(workflows.length).toBeGreaterThanOrEqual(3);

    for (const workflow of workflows) {
      const content = readFileSync(resolve(repoRoot, workflow), "utf8");
      expect(content, `${workflow} must declare top-level permissions`).toMatch(
        /^permissions:\s*$/mu,
      );

      const usesMatches = [...content.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gmu)];
      expect(usesMatches.length, `${workflow} should reference actions`).toBeGreaterThan(0);
      for (const [, target] of usesMatches) {
        if (!target || target.startsWith("./")) continue;
        expect(target, `${workflow} unpinned action: ${target}`).toMatch(PINNED_ACTION_RE);
      }
    }

    const releaseWorkflow = readFileSync(
      resolve(repoRoot, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(releaseWorkflow).not.toContain("ref: ${{ github.ref }}");
    expect(releaseWorkflow).toContain("ref: ${{ github.sha }}");
    expect(releaseWorkflow).toContain("ref: ${{ needs.validate-release.outputs.commit }}");
    expect(releaseWorkflow).toContain("node tooling/validate-release.ts");
    expect(releaseWorkflow).toContain("Verify release tag points to validated commit");
    expect(releaseWorkflow).toContain(
      "Verify release tag still points to validated commit before image push",
    );
    expect(releaseWorkflow).toContain(
      "name: Verify release tag still points to validated commit\n",
    );

    const securityWorkflow = readFileSync(
      resolve(repoRoot, ".github/workflows/security.yml"),
      "utf8",
    );
    expect(securityWorkflow).toContain("codeql-pr:");
    expect(securityWorkflow).toContain("security-events: read");
    expect(securityWorkflow).toContain("${PR_BASE_SHA}..${PR_HEAD_SHA}");
    expect(securityWorkflow).toContain(
      'git fetch --prune --tags origin "+refs/heads/*:refs/remotes/origin/*"',
    );
    expect(securityWorkflow).toContain("--log-opts=--all");
    expect(securityWorkflow).toContain("zricethezav/gitleaks:v8.24.3@sha256:");

    const prTitleWorkflow = readFileSync(
      resolve(repoRoot, ".github/workflows/pr-title.yml"),
      "utf8",
    );
    expect(prTitleWorkflow).toContain("name: Conventional PR Title");
    expect(prTitleWorkflow).toContain("edited");
    expect(prTitleWorkflow).toContain("node tooling/check-commit.ts --pr-title");

    const ciWorkflow = readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8");
    expect(ciWorkflow).toContain("detect-changes:");
    expect(ciWorkflow).toContain("node tooling/ci-changes.ts");

    const prMigrationsWorkflow = readFileSync(
      resolve(repoRoot, ".github/workflows/pr-migrations.yml"),
      "utf8",
    );
    expect(prMigrationsWorkflow).toContain("name: Database Migration Guard");
    expect(prMigrationsWorkflow).toContain("labeled");
    expect(prMigrationsWorkflow).toContain("unlabeled");
    expect(prMigrationsWorkflow).toContain("node tooling/check-migrations.ts --pr");
  });

  it("enforces strict SemVer 2.0.0 core/prerelease tags (without +build), manifest alignment, and non-empty release notes", () => {
    const changelog = `# Changelog

## [0.1.0] - 2026-12-13

- Initial open-source baseline.

## [0.2.0-rc.1] - 2026-12-20

- Release candidate.

## [0.3.0] - 2026-12-25
`;

    expect(validateReleaseMetadata({ tag: "v0.1.0", packageVersion: "0.1.0", changelog })).toEqual({
      tag: "v0.1.0",
      version: "0.1.0",
      prerelease: false,
      notes: "- Initial open-source baseline.\n",
    });

    expect(
      validateReleaseMetadata({ tag: "v0.2.0-rc.1", packageVersion: "0.2.0-rc.1", changelog }),
    ).toEqual({
      tag: "v0.2.0-rc.1",
      version: "0.2.0-rc.1",
      prerelease: true,
      notes: "- Release candidate.\n",
    });

    for (const badTag of [
      "v00.1.0",
      "v0.01.0",
      "v0.1.00",
      "v0.1.0-rc..1",
      "v0.1.0-01",
      "v0.1.0-",
      "v0.1.0+build.7",
      "0.1.0",
    ]) {
      expect(
        () =>
          validateReleaseMetadata({
            tag: badTag,
            packageVersion: badTag.replace(/^v/u, ""),
            changelog: `## [${badTag.replace(/^v/u, "")}]\n\n- note\n`,
          }),
        badTag,
      ).toThrow(/Invalid SemVer 2\.0\.0 release tag/u);
    }

    expect(() =>
      validateReleaseMetadata({ tag: "v0.1.0", packageVersion: "0.1.1", changelog }),
    ).toThrow(/does not match package\.json version/u);

    expect(() =>
      validateReleaseMetadata({ tag: "v0.3.0", packageVersion: "0.3.0", changelog }),
    ).toThrow(/missing a non-empty section/u);

    expect(() =>
      validateReleaseMetadata({ tag: "v0.4.0", packageVersion: "0.4.0", changelog }),
    ).toThrow(/missing a non-empty section/u);

    // Markdown AST heading parsing must ignore `## [...]` lines inside fenced code blocks,
    // both when rejecting a missing real version section and when preserving fences + trailing
    // entries inside a real version section up to the next real top-level version heading.
    const fencedOnlyChangelog = [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "```markdown",
      "## [0.1.0] - 2026-12-14",
      "",
      "- Example inside fence only.",
      "```",
      "",
    ].join("\n");

    const realWithFencedNextChangelog = [
      "# Changelog",
      "",
      "## [Unreleased]",
      "",
      "- Pending work.",
      "",
      "## [0.1.0] - 2026-12-14",
      "",
      "### Added",
      "",
      "- Example snippet:",
      "",
      "```markdown",
      "## [0.2.0] - 2026-12-20",
      "",
      "- Fake heading inside fenced code block.",
      "```",
      "",
      "- Real trailing entry after fence.",
      "",
      "## [0.2.0] - 2026-12-20",
      "",
      "- Next real release.",
      "",
    ].join("\n");

    const tempDir = mkdtempSync(join(tmpdir(), "validate-release-cli-"));
    try {
      writeFileSync(join(tempDir, "package.json"), JSON.stringify({ version: "0.1.0" }), "utf8");

      writeFileSync(join(tempDir, "CHANGELOG.md"), fencedOnlyChangelog, "utf8");
      const missingRun = spawnSync(
        process.execPath,
        [resolve(repoRoot, "tooling/validate-release.ts")],
        {
          cwd: repoRoot,
          env: { ...process.env, RELEASE_ROOT: tempDir, REF_NAME: "v0.1.0" },
          encoding: "utf8",
        },
      );
      expect(missingRun.status).toBe(1);
      expect(missingRun.stderr).toMatch(/missing a non-empty section for \[0\.1\.0\]/u);

      writeFileSync(join(tempDir, "CHANGELOG.md"), realWithFencedNextChangelog, "utf8");
      const validRun = spawnSync(
        process.execPath,
        [resolve(repoRoot, "tooling/validate-release.ts")],
        {
          cwd: repoRoot,
          env: { ...process.env, RELEASE_ROOT: tempDir, REF_NAME: "v0.1.0" },
          encoding: "utf8",
        },
      );
      expect(validRun.status).toBe(0);
      const writtenNotes = readFileSync(join(tempDir, "release-notes.md"), "utf8");
      expect(writtenNotes).toContain(
        "```markdown\n## [0.2.0] - 2026-12-20\n\n- Fake heading inside fenced code block.\n```",
      );
      expect(writtenNotes).toContain("- Real trailing entry after fence.");
      expect(writtenNotes).not.toContain("- Next real release.");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
