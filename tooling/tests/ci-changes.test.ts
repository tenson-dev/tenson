import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { classifyCiChanges } from "../ci-changes";

const repoRoot = resolve(import.meta.dirname, "../..");
const ciChangesScript = resolve(repoRoot, "tooling/ci-changes.ts");

describe("Path-based CI change classification", () => {
  it("runs the full matrix on push to main regardless of changed files", () => {
    expect(
      classifyCiChanges({
        files: ["README.md"],
        eventName: "push",
        ref: "refs/heads/main",
      }),
    ).toEqual({
      scaffold: true,
      appTests: true,
      e2e: true,
      docker: true,
    });
  });

  it("skips heavy jobs on direct push to develop", () => {
    expect(
      classifyCiChanges({
        files: ["apps/api/src/index.ts"],
        eventName: "push",
        ref: "refs/heads/develop",
      }),
    ).toEqual({
      scaffold: false,
      appTests: false,
      e2e: false,
      docker: false,
    });
  });

  it("skips scaffold, app tests, E2E, and Docker for docs, community, and root tooling/architecture changes", () => {
    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: [
          "README.md",
          "docs/adr/0037-squash-merge-conventional-commits-and-changelog.md",
          ".github/workflows/pr-title.yml",
          ".github/PULL_REQUEST_TEMPLATE.md",
          "tooling/check-commit.ts",
          "tooling/generate-changelog.ts",
          "tooling/tests/check-commit.test.ts",
          "tests/architecture/oss-readiness.test.ts",
          "lefthook.yml",
        ],
      }),
    ).toEqual({
      scaffold: false,
      appTests: false,
      e2e: false,
      docker: false,
    });
  });

  it("runs only app tests (web build/tests) for apps/web changes", () => {
    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: ["apps/web/content/docs/deployment.mdx", "apps/web/src/routes/index.tsx"],
      }),
    ).toEqual({
      scaffold: false,
      appTests: true,
      e2e: false,
      docker: false,
    });
  });

  it("runs scaffold and app tests for Plop generator changes without E2E or Docker", () => {
    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: ["tooling/plop/index.ts"],
      }),
    ).toEqual({
      scaffold: true,
      appTests: true,
      e2e: false,
      docker: false,
    });
  });

  it("scopes Docker-only and E2E-only changes cleanly", () => {
    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: ["docker/api.Dockerfile", "docker-compose.prod.yml"],
      }),
    ).toEqual({
      scaffold: false,
      appTests: false,
      e2e: false,
      docker: true,
    });

    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: ["e2e/auth.spec.ts"],
      }),
    ).toEqual({
      scaffold: false,
      appTests: false,
      e2e: true,
      docker: false,
    });

    expect(
      classifyCiChanges({
        eventName: "pull_request",
        files: ["docker-compose.yml"],
      }),
    ).toEqual({
      scaffold: false,
      appTests: false,
      e2e: true,
      docker: true,
    });
  });

  it("runs the full matrix for API/Admin/packages, root build/CI configs, empty diffs, and unclassified paths", () => {
    const fullPaths = [
      ["apps/api/src/app.ts"],
      ["apps/admin/src/main.tsx"],
      ["packages/db/src/schema.ts"],
      ["package.json"],
      ["pnpm-lock.yaml"],
      [".github/workflows/ci.yml"],
      ["unknown-new-dir/file.ts"],
      [],
    ];

    for (const files of fullPaths) {
      expect(classifyCiChanges({ eventName: "pull_request", files }), files.join(",")).toEqual({
        scaffold: true,
        appTests: true,
        e2e: true,
        docker: true,
      });
    }
  });

  it("writes GitHub Actions outputs cleanly when executed directly under native Node", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-changes-test-"));
    try {
      const outputPath = join(dir, "github-output.txt");
      writeFileSync(outputPath, "", "utf8");

      const run = spawnSync(process.execPath, [ciChangesScript], {
        cwd: repoRoot,
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: "push",
          GITHUB_REF: "refs/heads/main",
          GITHUB_OUTPUT: outputPath,
        },
        encoding: "utf8",
      });

      expect(run.status).toBe(0);
      expect(readFileSync(outputPath, "utf8")).toBe(
        "scaffold=true\napp_tests=true\ne2e=true\ndocker=true\n",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
