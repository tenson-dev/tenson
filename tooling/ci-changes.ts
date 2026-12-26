import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export interface CiChangeScope {
  scaffold: boolean;
  appTests: boolean;
  e2e: boolean;
  docker: boolean;
}

export interface ClassifyCiChangesInput {
  files: readonly string[];
  eventName?: string;
  ref?: string;
}

const ALL_ENABLED: CiChangeScope = {
  scaffold: true,
  appTests: true,
  e2e: true,
  docker: true,
};

const DOCS_AND_META_EXACT = new Set([
  "README.md",
  "README.en.md",
  "README.ja.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "AGENTS.md",
  "GLOSSARY.md",
  "DESIGN.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "LICENSE",
  "skills-lock.json",
  ".gitignore",
  ".gitleaksignore",
  ".npmrc",
  "lefthook.yml",
  ".github/PULL_REQUEST_TEMPLATE.md",
  ".github/CODEOWNERS",
  ".github/dependabot.yml",
  ".github/workflows/pr-title.yml",
  ".github/workflows/pr-migrations.yml",
  ".github/workflows/release.yml",
  ".github/workflows/security.yml",
]);

const DOCS_AND_META_PREFIXES = [
  "docs/",
  ".agents/",
  ".claude/",
  ".vscode/",
  ".github/ISSUE_TEMPLATE/",
  "ops/",
] as const;

const ROOT_TOOLING_TESTS_PATTERNS = [
  /^tooling\/check-[^/]+\.ts$/u,
  /^tooling\/(?:ci-changes|generate-changelog|validate-release)\.ts$/u,
  /^tooling\/tests\//u,
  /^tests\/architecture\//u,
] as const;

const FULL_CI_EXACT = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "turbo.json",
  "tsconfig.json",
  "vitest.config.ts",
  "oxlint.config.ts",
  "oxfmt.config.ts",
  ".node-version",
  ".github/workflows/ci.yml",
]);

const FULL_CI_PREFIXES = [
  "apps/api/",
  "apps/admin/",
  "packages/",
  "services/",
  "tooling/tsconfig/",
] as const;

const DOCKER_ONLY_EXACT = new Set([
  "docker-compose.prod.yml",
  ".dockerignore",
  ".env.production.example",
]);

const E2E_AND_DOCKER_EXACT = new Set([
  "docker-compose.yml",
  "docker-compose.override.yml",
  ".env.example",
]);

function normalizePath(file: string): string {
  return file.trim().replaceAll("\\", "/").replace(/^\.\//u, "");
}

function isDocsOrMetaOnly(path: string): boolean {
  if (DOCS_AND_META_EXACT.has(path)) return true;
  return DOCS_AND_META_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isRootToolingOrArchTest(path: string): boolean {
  return ROOT_TOOLING_TESTS_PATTERNS.some((pattern) => pattern.test(path));
}

function isFullCiPath(path: string): boolean {
  if (FULL_CI_EXACT.has(path)) return true;
  return FULL_CI_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function classifyCiChanges(input: ClassifyCiChangesInput): CiChangeScope {
  // Release baseline pushes to main always run the full verification matrix.
  if (input.eventName === "push" && input.ref === "refs/heads/main") {
    return { ...ALL_ENABLED };
  }

  // Direct develop pushes skip heavy jobs in ci.yml; only quality-gates runs there.
  if (input.eventName === "push" && input.ref === "refs/heads/develop") {
    return { scaffold: false, appTests: false, e2e: false, docker: false };
  }

  const normalizedFiles = input.files.map(normalizePath).filter(Boolean);
  // Fail-open when no diff list is available on a PR so checks are never silently skipped.
  if (normalizedFiles.length === 0) {
    return { ...ALL_ENABLED };
  }

  const scope: CiChangeScope = {
    scaffold: false,
    appTests: false,
    e2e: false,
    docker: false,
  };

  for (const path of normalizedFiles) {
    if (isDocsOrMetaOnly(path) || isRootToolingOrArchTest(path)) {
      continue;
    }

    if (isFullCiPath(path)) {
      return { ...ALL_ENABLED };
    }

    if (path.startsWith("apps/web/")) {
      scope.appTests = true;
      continue;
    }

    if (path.startsWith("tooling/plop/") || path === "plopfile.mjs") {
      scope.scaffold = true;
      scope.appTests = true;
      continue;
    }

    if (path.startsWith("e2e/") || path === "playwright.config.ts") {
      scope.e2e = true;
      continue;
    }

    if (path.startsWith("docker/") || DOCKER_ONLY_EXACT.has(path)) {
      scope.docker = true;
      continue;
    }

    if (E2E_AND_DOCKER_EXACT.has(path)) {
      scope.e2e = true;
      scope.docker = true;
      continue;
    }

    // Fail-safe: any unclassified path triggers the full matrix.
    return { ...ALL_ENABLED };
  }

  return scope;
}

export function readChangedFilesFromGit(baseSha: string, headSha: string, cwd: string): string[] {
  const output = execFileSync("git", ["diff", "--name-only", `${baseSha}...${headSha}`], {
    cwd,
    encoding: "utf8",
  });
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

if (import.meta.main) {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const ref = process.env.GITHUB_REF;
  const baseSha = process.env.PR_BASE_SHA?.trim();
  const headSha = process.env.PR_HEAD_SHA?.trim();

  let files: string[] = [];
  if (eventName === "pull_request" && baseSha && headSha) {
    try {
      files = readChangedFilesFromGit(baseSha, headSha, process.cwd());
    } catch (error) {
      console.warn(
        `Failed to compute git diff (${baseSha}...${headSha}); falling back to full CI:`,
        error instanceof Error ? error.message : String(error),
      );
      files = [];
    }
  }

  const decision = classifyCiChanges({ files, eventName, ref });
  const outputLines = [
    `scaffold=${String(decision.scaffold)}`,
    `app_tests=${String(decision.appTests)}`,
    `e2e=${String(decision.e2e)}`,
    `docker=${String(decision.docker)}`,
  ];

  console.log(
    `CI change detection (event=${eventName ?? "local"}, ref=${ref ?? "unknown"}, files=${files.length}): ${outputLines.join(", ")}`,
  );

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputLines.join("\n")}\n`, "utf8");
  }
}
