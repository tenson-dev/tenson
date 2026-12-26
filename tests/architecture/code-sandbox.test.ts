import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import ts from "typescript";
import { it, expect } from "vitest";

import { repoRoot } from "./workspaces";

function hostExecution(text: string, audio = false) {
  const source = ts.createSourceFile("source.ts", text, ts.ScriptTarget.Latest);
  function forbidden(node: ts.Node): boolean {
    // The existing media reader shells out only to ffmpeg and ffprobe.
    // Permit just that import, and verify both command names below.
    if (
      audio &&
      ts.isImportDeclaration(node) &&
      node.getText(source) === 'import { execFile } from "node:child_process";'
    )
      return false;
    if (ts.isStringLiteralLike(node) && /^(?:node:)?(?:child_process|vm)$/.test(node.text))
      return true;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const target = node.expression;
      if (audio && ts.isIdentifier(target) && target.text === "run") {
        const command = node.arguments?.[0];
        if (
          !command ||
          !ts.isStringLiteral(command) ||
          !["ffmpeg", "ffprobe"].includes(command.text)
        )
          return true;
      }
      if (ts.isIdentifier(target) && ["eval", "Function"].includes(target.text)) return true;
      if (ts.isPropertyAccessExpression(target) && ["eval", "Function"].includes(target.name.text))
        return true;
    }
    return ts.forEachChild(node, forbiddenChild) ?? false;
  }
  function forbiddenChild(node: ts.Node) {
    return forbidden(node) || undefined;
  }
  return forbidden(source);
}
it("forbids host execution in both sandbox adapters and API Agent modules", () => {
  for (const example of [
    'import "node:vm"',
    'require("child_process")',
    'import("node:child_process")',
    "eval(code)",
    "new Function(code)",
  ])
    expect(hostExecution(example)).toBe(true);
  for (const dir of ["packages/agent/src/code-mode", "apps/api/src/modules/agent"]) {
    const cwd = join(repoRoot, dir);
    const files = globSync("**/*.{ts,tsx,js,mjs,cjs,mts,cts}", { cwd });
    expect(files.length).toBeGreaterThan(0);
    expect(
      files.filter((file) =>
        hostExecution(
          readFileSync(join(cwd, file), "utf8"),
          dir === "apps/api/src/modules/agent" && file === "attachments/media/audio.ts",
        ),
      ),
    ).toEqual([]);
  }
});

it("includes the standalone sandbox gateway in root type and test checks", () => {
  const { scripts } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  expect(scripts.typecheck).toContain("tsc -p services/sandbox-gateway/tsconfig.json --noEmit");
  expect(scripts["test:sandbox-gateway"]).toBe(
    "node --import tsx --test services/sandbox-gateway/*.test.ts",
  );
  expect(scripts["repo:check"]).toContain("pnpm test:sandbox-gateway");
  for (const name of ["test", "test:unit"]) {
    expect(scripts[name]?.split(" ")).toContain("repo:check");
  }
});
