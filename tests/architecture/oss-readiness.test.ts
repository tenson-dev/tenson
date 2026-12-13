import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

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

const FORBIDDEN_TRACKED_PREFIXES = [
  ".remember/",
  ".vercel/",
  ".claude/settings.local.json",
] as const;

const PINNED_ACTION_RE = /^[^@\s]+@[0-9a-f]{40}$/u;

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

  it("keeps package metadata consistent across the root and every workspace manifest", () => {
    const rootManifest = manifests.find(({ file }) => file === "package.json")?.pkg;
    expect(rootManifest?.license).toBe("MIT");
    expect(rootManifest?.version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(rootManifest?.keywords?.length).toBeGreaterThan(0);

    for (const { file, dir, pkg } of manifests) {
      expect(pkg.license, `${file} license`).toBe(rootManifest?.license);
      expect(pkg.version, `${file} version`).toBe(rootManifest?.version);
      expect(pkg.description?.trim().length, `${file} description`).toBeGreaterThan(0);
      expect(pkg.author, `${file} author`).toBeDefined();
      expect(pkg.homepage, `${file} homepage`).toMatch(/^https:\/\//u);

      const bugsUrl = typeof pkg.bugs === "string" ? pkg.bugs : pkg.bugs?.url;
      expect(bugsUrl, `${file} bugs.url`).toMatch(/^https:\/\//u);

      const repoObj = typeof pkg.repository === "string" ? { url: pkg.repository } : pkg.repository;
      expect(repoObj?.url, `${file} repository.url`).toMatch(/^https:\/\/github\.com\//u);
      if (file !== "package.json") {
        expect(repoObj?.directory, `${file} repository.directory`).toBe(dir);
      }
    }
  });

  it("ignores local agent/tooling state and keeps forbidden assets out of the repository", () => {
    const gitignore = readFileSync(resolve(repoRoot, ".gitignore"), "utf8");
    for (const entry of [
      ".remember/",
      ".vercel/",
      ".claude/settings.local.json",
      "coverage/",
      "*.log",
    ]) {
      expect(gitignore).toContain(entry);
    }

    const dockerignore = readFileSync(resolve(repoRoot, ".dockerignore"), "utf8");
    for (const entry of [".remember", ".vercel", "*.log"]) {
      expect(dockerignore).toContain(entry);
    }

    const tracked = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    const forbiddenTracked = tracked.filter((file) =>
      FORBIDDEN_TRACKED_PREFIXES.some((prefix) => file === prefix || file.startsWith(prefix)),
    );
    expect(forbiddenTracked).toEqual([]);
  });

  it("keeps relative Markdown links in README.md and README.en.md valid and locale-aligned", () => {
    const linkRe = /\[[^\]]+\]\((\.\/[^)#\s]+)(?:#[^)\s]+)?\)/gu;
    for (const readme of ["README.md", "README.en.md"]) {
      const content = readFileSync(resolve(repoRoot, readme), "utf8");
      const matches = [...content.matchAll(linkRe)];
      expect(matches.length).toBeGreaterThan(0);
      for (const [, relPath] of matches) {
        if (!relPath) continue;
        expect(existsSync(resolve(repoRoot, relPath)), `${readme} broken link: ${relPath}`).toBe(
          true,
        );
        if (
          readme === "README.en.md" &&
          relPath.endsWith(".mdx") &&
          !relPath.endsWith(".en-US.mdx")
        ) {
          const englishCounterpart = relPath.replace(/\.mdx$/u, ".en-US.mdx");
          expect(
            existsSync(resolve(repoRoot, englishCounterpart)),
            `README.en.md should link to ${englishCounterpart} instead of ${relPath}`,
          ).toBe(false);
        }
      }
    }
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
  });
});
