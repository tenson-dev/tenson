import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { expect, it } from "vitest";

import { createLastModifiedResolver } from "@/lib/last-modified";

it("uses each document's own commit only in full history and honors explicit dates in both clones", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(path.resolve("node_modules/last-modified-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const full = path.join(root, "full");
  const shallow = path.join(root, "shallow");
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", full]);

  function git(args: string[], date?: string) {
    execFileSync("git", ["-c", "user.name=Docs", "-c", "user.email=docs@example.org", ...args], {
      cwd: full,
      env: { ...process.env, GIT_COMMITTER_DATE: date },
      stdio: "pipe",
    });
  }

  function commit(file: string, date: string) {
    writeFileSync(path.join(full, file), `# Tenson ${date}`);
    git(["add", file]);
    git(["commit", "--no-gpg-sign", "-m", file], date);
  }

  commit("index.mdx", "2025-01-01T01:00:00+08:00");
  git(["checkout", "-b", "feat/translation"]);
  commit("index.en-US.mdx", "2025-01-02T02:00:00+08:00");
  // 合并时手动修订的文档应记录合并提交本身的日期。
  git(["checkout", "main"]);
  git(["merge", "--no-ff", "--no-commit", "feat/translation"]);
  commit("index.mdx", "2025-01-03T03:00:00+08:00");
  execFileSync("git", ["clone", "--quiet", "--depth=1", pathToFileURL(full).href, shallow]);

  const fromFull = createLastModifiedResolver(full);
  const fromShallow = createLastModifiedResolver(shallow);
  expect(fromFull("index.mdx")).toBe("2025-01-03T03:00:00+08:00");
  expect(fromFull("index.en-US.mdx")).toBe("2025-01-02T02:00:00+08:00");
  expect(fromShallow("index.mdx")).toBeUndefined();
  expect(fromFull("index.mdx", "2026-01-01")).toBe("2026-01-01");
  expect(fromShallow("index.mdx", "2026-01-01")).toBe("2026-01-01");
});
