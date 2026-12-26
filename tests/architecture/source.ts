import { globSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

import ts from "typescript";

import { standardLibraryError } from "./standard-library";
import { projectConfig, repoPath } from "./typescript";
import { allowedPackages, dependencyError, packages, repoRoot } from "./workspaces";

const projects = new Map(
  Object.keys(allowedPackages).map((dir) => {
    const { options } = projectConfig(dir);
    const cache = ts.createModuleResolutionCache(
      resolve(repoRoot, dir),
      (path) => (ts.sys.useCaseSensitiveFileNames ? path : path.toLowerCase()),
      options,
    );
    return [dir, { options, cache }];
  }),
);

export function sourceFiles() {
  const source = "**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}";
  const patterns = [...projects.keys()].flatMap((dir) => [
    `${dir}/{src,tests}/${source}`,
    `${dir}/server.mjs`,
  ]);
  return globSync([...patterns, `tooling/${source}`], {
    cwd: repoRoot,
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/routeTree.gen.ts",
      "**/src/generated/schema.d.ts",
    ],
  }).map((name) => ({
    file: name.split(sep).join("/"),
    text: readFileSync(resolve(repoRoot, name), "utf8"),
  }));
}

function isModuleSpecifier(node: ts.StringLiteralLike) {
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent))
    return parent.moduleSpecifier === node;
  if (ts.isExternalModuleReference(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return ts.isImportTypeNode(parent.parent);
  return (
    ts.isCallExpression(parent) &&
    parent.arguments[0] === node &&
    (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(parent.expression) && parent.expression.text === "require"))
  );
}

function importError(file: string, dir: string, specifier: string) {
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  const target = packages.get(name);
  const test = file.startsWith(dir + "/tests/") || file.startsWith("tooling/tests/");
  if (!specifier.startsWith(".") && target?.dir !== dir) {
    const usage = test ? "test" : file.startsWith("tooling/") ? "tool" : "runtime";
    const reason = dependencyError(dir, name, usage);
    if (reason) return reason;
  }
  if (!test && specifier === "@tenson/agent/testing") {
    return "测试工具只能由 tests 引用";
  }
  if (name === "@tenson/agent" && !test) {
    if (dir === "apps/admin" && !["@tenson/agent/client", "@tenson/agent/ui"].includes(specifier))
      return "Admin 只能使用 Agent 的 client 和 ui 入口";
    if (
      dir === "apps/api" &&
      ![
        "@tenson/agent/server",
        "@tenson/agent/activities",
        "@tenson/agent/mcp",
        "@tenson/agent/code-mode",
      ].includes(specifier)
    )
      return "API 只能使用 Agent 的 server、activities、mcp 和 code-mode 入口";
  }
  if (target) {
    const subpath = "." + specifier.slice(name.length);
    const keys = Object.keys(target.pkg.exports ?? {});
    if (
      subpath.split("/").includes("..") ||
      !keys.some(
        (key) => key === subpath || (key.endsWith("/*") && subpath.startsWith(key.slice(0, -1))),
      )
    ) {
      return "请使用包的公开导出";
    }
  }
  if (
    dir === "apps/api" &&
    !test &&
    (specifier === "drizzle-orm/node-postgres/migrator" || specifier.endsWith("/migrate-cli"))
  ) {
    return "迁移由 packages/db 独立执行";
  }
  if (file.startsWith("tooling/")) return;
  const { options, cache } = projects.get(dir)!;
  // 普通外部依赖已按包名检查，只有路径和 tsconfig 别名需要查询文件系统。
  if (
    !specifier.startsWith(".") &&
    !specifier.startsWith("/") &&
    !Object.keys(options.paths ?? {}).some((key) => specifier.startsWith(key.split("*")[0]!))
  )
    return;
  const filename = resolve(repoRoot, file);
  const resolved = ts.resolveModuleName(specifier, filename, options, ts.sys, cache).resolvedModule
    ?.resolvedFileName;
  const path =
    resolved ?? (specifier.startsWith(".") ? resolve(dirname(filename), specifier) : undefined);
  if (!path) return;
  const location = repoPath(path);
  const owner = location.split("/").slice(0, 2).join("/");
  if (owner !== dir && /^(apps|packages)\//u.test(owner) && target?.dir !== owner) {
    return "跨工作区引用必须通过允许依赖的包名和公开导出";
  }
  if (!test && location.startsWith(owner + "/tests/")) return "生产代码不能依赖测试实现";
  if (test && location.startsWith(dir + "/src/")) {
    if (dir === "apps/admin" && !specifier.startsWith("@/")) return "Admin 测试通过 @/ 引用源码";
    if (dir === "packages/ui" && name !== "@tenson/ui")
      return "UI 测试通过 @tenson/ui 的公开导出验证组件";
  }
}

function classError(node: ts.StringLiteralLike | ts.TemplateLiteralToken, admin: boolean) {
  const radius = admin && /(?:^|\s|:)!?(rounded-[234]xl)!?(?=\s|$)/u.exec(node.text);
  const disabled = /(?:^|\s|:)has-\[data-disabled\]:/u.test(node.text);
  if (!radius && !disabled) return;
  const isClass = ts.findAncestor(node, (parent) => {
    if (
      ts.isJsxAttribute(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isVariableDeclaration(parent)
    ) {
      return parent.name.getText() === "className";
    }
    return (
      ts.isCallExpression(parent) &&
      ts.isIdentifier(parent.expression) &&
      ["cn", "cva", "clsx", "twMerge"].includes(parent.expression.text)
    );
  });
  if (!isClass) return;
  return radius
    ? `${radius[1]} 请沿用组件默认圆角，容器使用 rounded-xl`
    : "请使用 has-data-disabled: 属性变体";
}

const UNICODE_ICON_RE = /[▸▾▶▼◀▲►◄▻◅◁▷△▽✕✖✗✘✓✔└├☰⋮]/u;

function unicodeIconError(node: ts.Node) {
  if (!ts.isJsxText(node) && !ts.isStringLiteralLike(node) && !ts.isTemplateLiteralToken(node)) {
    return;
  }
  const match = UNICODE_ICON_RE.exec(node.text);
  if (!match) return;
  const inJsxAttr = ts.findAncestor(node, ts.isJsxAttribute);
  if (inJsxAttr) return;
  const inJsxContent =
    ts.isJsxText(node) ||
    Boolean(ts.findAncestor(node, (parent) => ts.isJsxElement(parent) || ts.isJsxFragment(parent)));
  if (!inJsxContent) return;
  return `请使用 @hugeicons/core-free-icons 图标组件替代硬编码 Unicode 符号（${match[0]}）`;
}

export function checkSource(file: string, text: string) {
  const dir = file.split("/").slice(0, 2).join("/");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const styles = file.startsWith("apps/admin/src/") || file.startsWith("packages/ui/src/");
  const uiTsx =
    file.endsWith(".tsx") &&
    (file.startsWith("apps/admin/src/") ||
      file.startsWith("apps/web/src/") ||
      file.startsWith("packages/ui/src/"));
  function report(node: ts.Node, error: string) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    problems.push(`${file}:${line + 1} — ${error}`);
  }
  function visit(node: ts.Node) {
    const standard = standardLibraryError(file, node);
    if (standard) report(node, standard);
    if (uiTsx) {
      const iconError = unicodeIconError(node);
      if (iconError) report(node, iconError);
    }
    if (ts.isStringLiteralLike(node) && isModuleSpecifier(node)) {
      const specifier = node.text.split("?")[0]!;
      const locale = file.match(/^apps\/(?:api|admin)\/src\/i18n\/messages\/([^/]+)\//u)?.[1];
      const other = specifier.match(/(?:^|\/)(zh-CN|ja-JP|en-US)(?:\/|\.[jt]s|$)/u)?.[1];
      const error =
        locale && other && locale !== other
          ? `请引用 ${locale} 的词条`
          : importError(file, dir, specifier);
      if (error) report(node, `${specifier} — ${error}`);
    } else if (styles && (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))) {
      const error = classError(node, dir === "apps/admin");
      if (error) report(node, error);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return problems;
}
