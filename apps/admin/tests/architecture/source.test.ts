import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { forbiddenAuthReference, listFiles } from "../support/architecture";

const srcDir = resolve(import.meta.dirname, "../../src");
const routesDir = resolve(srcDir, "routes");
const TABLE_SHELL_TAGS = new Set(["ServerDataTable", "AdminDataTable"]);

function parseTsx(source: string, filePath: string): ts.SourceFile {
  return ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function getLineNumber(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function getJsxTagName(node: ts.JsxOpeningLikeElement): string {
  return node.tagName.getText(node.getSourceFile());
}

function getJsxAttribute(
  node: ts.JsxOpeningLikeElement,
  name: string,
): ts.JsxAttribute | undefined {
  for (const prop of node.attributes.properties) {
    if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && prop.name.text === name) {
      return prop;
    }
  }
  return undefined;
}

function readStaticStringAttr(attr: ts.JsxAttribute | undefined): string | null {
  if (!attr?.initializer) return null;
  if (ts.isStringLiteral(attr.initializer)) return attr.initializer.text;
  if (
    ts.isJsxExpression(attr.initializer) &&
    attr.initializer.expression &&
    (ts.isStringLiteral(attr.initializer.expression) ||
      ts.isNoSubstitutionTemplateLiteral(attr.initializer.expression))
  ) {
    return attr.initializer.expression.text;
  }
  return null;
}

function isFalseBooleanAttr(attr: ts.JsxAttribute | undefined): boolean {
  return Boolean(
    attr?.initializer &&
    ts.isJsxExpression(attr.initializer) &&
    attr.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword,
  );
}

function findSelectInTableFilters(source: string, filePath: string): string[] {
  const sf = parseTsx(source, filePath);
  const violations: string[] = [];

  const checkFiltersSubtree = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      getJsxTagName(node) === "Select"
    ) {
      violations.push(`${filePath}:${getLineNumber(sf, node)}`);
    }
    ts.forEachChild(node, checkFiltersSubtree);
  };

  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      TABLE_SHELL_TAGS.has(getJsxTagName(node))
    ) {
      const filtersAttr = getJsxAttribute(node, "filters");
      if (filtersAttr?.initializer) {
        checkFiltersSubtree(filtersAttr.initializer);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

function findMultiTablePreferenceKeyViolations(source: string, filePath: string): string[] {
  const sf = parseTsx(source, filePath);
  const tables: ts.JsxOpeningLikeElement[] = [];

  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      TABLE_SHELL_TAGS.has(getJsxTagName(node))
    ) {
      tables.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (tables.length < 2) return [];

  const violations: string[] = [];
  const seenKeys = new Set<string>();
  for (const table of tables) {
    if (isFalseBooleanAttr(getJsxAttribute(table, "persistPreferences"))) continue;
    const prefAttr = getJsxAttribute(table, "preferenceKey");
    if (!prefAttr?.initializer) {
      violations.push(`${filePath}:${getLineNumber(sf, table)} missing preferenceKey`);
      continue;
    }
    const staticKey = readStaticStringAttr(prefAttr);
    if (staticKey !== null) {
      if (staticKey.trim().length === 0) {
        violations.push(`${filePath}:${getLineNumber(sf, table)} empty preferenceKey`);
      } else if (seenKeys.has(staticKey)) {
        violations.push(
          `${filePath}:${getLineNumber(sf, table)} duplicate preferenceKey "${staticKey}"`,
        );
      } else {
        seenKeys.add(staticKey);
      }
    }
  }
  return violations;
}

function unwrapExpression(value: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAssertionExpression(value) ||
    ts.isSatisfiesExpression(value)
  ) {
    return unwrapExpression(value.expression);
  }
  return value;
}

function hasExplicitActionLabel(argument: ts.Expression | undefined): boolean {
  if (!argument) return false;
  const options = unwrapExpression(argument);
  if (!ts.isObjectLiteralExpression(options)) return false;
  const hasInlineActions = options.properties.some((property) => {
    if (!ts.isPropertyAssignment(property)) return false;
    const { name } = property;
    if (!(ts.isIdentifier(name) || ts.isStringLiteralLike(name)) || name.text !== "maxInline")
      return false;
    const value = unwrapExpression(property.initializer);
    return ts.isNumericLiteral(value) && Number(value.text) > 0;
  });
  return options.properties.some((property) => {
    const name = property.name;
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteralLike(name))) return false;
    if (name.text !== "rowLabel" && (hasInlineActions || name.text !== "triggerLabel"))
      return false;
    if (!ts.isPropertyAssignment(property)) {
      return ts.isShorthandPropertyAssignment(property) || ts.isMethodDeclaration(property);
    }
    const value = unwrapExpression(property.initializer);
    if (ts.isStringLiteralLike(value)) return value.text.trim() !== "";
    return (
      value.kind !== ts.SyntaxKind.NullKeyword &&
      !(ts.isIdentifier(value) && value.text === "undefined")
    );
  });
}

function findUnlabeledActionsColumns(source: string, filePath: string): string[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const names = new Set(["createActionsColumn"]);
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const imports = statement.importClause?.namedBindings;
    if (!imports || !ts.isNamedImports(imports)) continue;
    for (const spec of imports.elements) {
      if (spec.propertyName?.text === "createActionsColumn") names.add(spec.name.text);
    }
  }
  const isActionsColumn = (callee: ts.Expression) => {
    if (ts.isIdentifier(callee)) return names.has(callee.text);
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "createActionsColumn";
    return (
      ts.isElementAccessExpression(callee) &&
      ts.isStringLiteralLike(callee.argumentExpression) &&
      callee.argumentExpression.text === "createActionsColumn"
    );
  };
  const violations: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      isActionsColumn(unwrapExpression(node.expression)) &&
      !hasExplicitActionLabel(node.arguments[0])
    ) {
      violations.push(`${filePath}:${getLineNumber(sf, node)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

function findRawFormControls(source: string, filePath: string): string[] {
  const sf = parseTsx(source, filePath);
  const violations: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = getJsxTagName(node);
      if (["input", "textarea", "select"].includes(tag)) {
        violations.push(`${filePath}:${getLineNumber(sf, node)} <${tag}>`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

function findCheckboxesWithoutId(source: string, filePath: string): string[] {
  const sf = parseTsx(source, filePath);
  const violations: string[] = [];

  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      getJsxTagName(node) === "Checkbox"
    ) {
      const hasId = Boolean(getJsxAttribute(node, "id"));
      const hasSpread = node.attributes.properties.some(ts.isJsxSpreadAttribute);
      if (!hasId && !hasSpread) {
        violations.push(`${filePath}:${getLineNumber(sf, node)}`);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return violations;
}

const BROWSER_DIALOG_NAMES = new Set(["alert", "confirm", "prompt"]);
const GLOBAL_DIALOG_RECEIVERS = new Set(["window", "globalThis", "self"]);

function collectDeclaredNames(node: ts.Node, into: Set<string>) {
  const collectBinding = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) {
      into.add(name.text);
      return;
    }
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) collectBinding(element.name);
    }
  };
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
    collectBinding(node.name);
  } else if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) {
    into.add(node.name.text);
  } else if (ts.isImportClause(node)) {
    if (node.name) into.add(node.name.text);
    if (node.namedBindings) {
      if (ts.isNamespaceImport(node.namedBindings)) {
        into.add(node.namedBindings.name.text);
      } else {
        for (const spec of node.namedBindings.elements) {
          into.add(spec.name.text);
        }
      }
    }
  }
}

function findBrowserDialogCalls(source: string, filePath: string): string[] {
  const sf = parseTsx(source, filePath);
  const violations: string[] = [];

  const visit = (node: ts.Node, declared: ReadonlySet<string>) => {
    let nextDeclared = declared;
    if (
      ts.isSourceFile(node) ||
      ts.isBlock(node) ||
      ts.isFunctionLike(node) ||
      ts.isModuleBlock(node)
    ) {
      const scopeNames = new Set(declared);
      const collectInScope = (child: ts.Node) => {
        collectDeclaredNames(child, scopeNames);
        if (ts.isVariableStatement(child) || ts.isVariableDeclarationList(child)) {
          ts.forEachChild(child, collectInScope);
        } else if (ts.isImportDeclaration(child) && child.importClause) {
          collectDeclaredNames(child.importClause, scopeNames);
        }
      };
      if (ts.isFunctionLike(node)) {
        for (const param of node.parameters) collectDeclaredNames(param, scopeNames);
      }
      if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
        for (const stmt of node.statements) collectInScope(stmt);
      }
      nextDeclared = scopeNames;
    }

    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      if (
        ts.isIdentifier(expr) &&
        BROWSER_DIALOG_NAMES.has(expr.text) &&
        !nextDeclared.has(expr.text)
      ) {
        violations.push(`${filePath}:${getLineNumber(sf, node)} (${expr.text})`);
      } else if (
        ts.isPropertyAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        GLOBAL_DIALOG_RECEIVERS.has(expr.expression.text) &&
        BROWSER_DIALOG_NAMES.has(expr.name.text)
      ) {
        violations.push(
          `${filePath}:${getLineNumber(sf, node)} (${expr.expression.text}.${expr.name.text})`,
        );
      } else if (
        ts.isElementAccessExpression(expr) &&
        ts.isIdentifier(expr.expression) &&
        GLOBAL_DIALOG_RECEIVERS.has(expr.expression.text) &&
        ts.isStringLiteralLike(expr.argumentExpression) &&
        BROWSER_DIALOG_NAMES.has(expr.argumentExpression.text)
      ) {
        violations.push(
          `${filePath}:${getLineNumber(sf, node)} (${expr.expression.text}.${expr.argumentExpression.text})`,
        );
      }
    }

    ts.forEachChild(node, (child) => visit(child, nextDeclared));
  };

  visit(sf, new Set());
  return violations;
}

describe("ADR-0001 & ADR-0011 architecture boundary for apps/admin", () => {
  it("keeps auth engine references out of admin source", () => {
    const sourceFiles = [
      ...listFiles(srcDir, /\.(ts|tsx|js|jsx|mjs|cjs)$/),
      resolve(srcDir, "../server.mjs"),
    ];
    for (const filePath of sourceFiles) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Forbidden auth engine reference in ${filePath}`).not.toMatch(
        forbiddenAuthReference,
      );
    }
  });

  it("enforces GLOSSARY.md canonical terminology across apps/admin/src", () => {
    const menuSearchFile = resolve(srcDir, "lib/layout/menu.ts");

    for (const filePath of listFiles(srcDir, /\.(ts|tsx)$/)) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Use canonical "用户" instead of "账号" in ${filePath}`).not.toContain("账号");
      if (filePath === menuSearchFile) continue;
      expect(
        source,
        `Use canonical "操作审计日志" instead of "操作日志" in ${filePath}`,
      ).not.toContain("操作日志");
    }
  });
});

describe("Admin UI design system & accessibility architecture guards", () => {
  it("requires rowLabel for inline actions and accepts triggerLabel for menu-only columns", () => {
    expect(
      findUnlabeledActionsColumns(
        `import { createActionsColumn as column } from "@tenson/ui/blocks/data-table";
       createActionsColumn<User>({ actions });
       column({ ...options });
       table.createActionsColumn({ actions: [{ rowLabel: "nested" }] });
       createActionsColumn(options);
       createActionsColumn({ actions, triggerLabel: " " });
       createActionsColumn({ actions, rowLabel: undefined });
       table["createActionsColumn"]({ actions });
       createActionsColumn({ actions, triggerLabel: ("  " as const) });
       createActionsColumn({ actions, maxInline: 1, triggerLabel });
       column({ "maxInline": (2 as const), rowLabel: " ", triggerLabel: "More" });`,
        "fixture.tsx",
      ),
    ).toEqual([
      "fixture.tsx:2",
      "fixture.tsx:3",
      "fixture.tsx:4",
      "fixture.tsx:5",
      "fixture.tsx:6",
      "fixture.tsx:7",
      "fixture.tsx:8",
      "fixture.tsx:9",
      "fixture.tsx:10",
      "fixture.tsx:11",
    ]);
    expect(
      findUnlabeledActionsColumns(
        `createActionsColumn<User>({ actions, rowLabel: (row) => row.original.username });
       createActionsColumn({ ...options, triggerLabel });
       table.createActionsColumn({ "rowLabel": label });
       createActionsColumn({ actions, rowLabel(row) { return row.id; } });
       createActionsColumn(({ actions, rowLabel } satisfies Options));
       createActionsColumn({ actions, triggerLabel: "Actions for Chen" } as const);
       createActionsColumn({ actions, maxInline: 0, triggerLabel });
       createActionsColumn({ actions, rowLabel, maxInline: 2 });`,
        "ok.tsx",
      ),
    ).toEqual([]);
    const violations = listFiles(srcDir, /\.[jt]sx?$/).flatMap((path) =>
      findUnlabeledActionsColumns(readFileSync(path, "utf8"), relative(srcDir, path)),
    );
    expect(
      violations,
      "Use rowLabel for inline actions, rowLabel or triggerLabel for menus (ADR-0041)",
    ).toEqual([]);
  });

  it("forbids raw input, textarea and select controls in Admin JSX", () => {
    expect(
      findRawFormControls(
        `<>
        <input type="search" />
        <textarea>Note</textarea>
        <select><option>Option</option></select>
      </>`,
        "fixture.tsx",
      ),
    ).toEqual(["fixture.tsx:2 <input>", "fixture.tsx:3 <textarea>", "fixture.tsx:4 <select>"]);
    expect(
      findRawFormControls(
        `<><Input /><Textarea /><Select /><Button /><span>{"<input>"}</span></>`,
        "ok.tsx",
      ),
    ).toEqual([]);
    const violations = listFiles(srcDir, /\.[jt]sx$/).flatMap((path) =>
      findRawFormControls(readFileSync(path, "utf8"), relative(srcDir, path)),
    );
    expect(violations, "Use the @tenson/ui form controls (ADR-0041)").toEqual([]);
  });

  it("forbids <Select> inside ServerDataTable/AdminDataTable toolbar filters", () => {
    expect(
      findSelectInTableFilters(
        `<ServerDataTable filters={<><Select value="all"><SelectTrigger /></Select></>} />`,
        "fixture.tsx",
      ),
    ).toEqual(["fixture.tsx:1"]);

    const violations: string[] = [];
    for (const filePath of listFiles(srcDir, /\.tsx$/)) {
      violations.push(
        ...findSelectInTableFilters(readFileSync(filePath, "utf8"), relative(srcDir, filePath)),
      );
    }
    expect(
      violations,
      "Use DataTableFacetedFilter / DataTableDictionaryFilter instead of <Select> in table toolbar filters",
    ).toEqual([]);
  });

  it("requires unique preferenceKey when a route renders multiple data tables", () => {
    expect(
      findMultiTablePreferenceKeyViolations(
        `export function Page() { return <><ServerDataTable /><ServerDataTable /></>; }`,
        "fixture.tsx",
      ),
    ).toHaveLength(2);
    expect(
      findMultiTablePreferenceKeyViolations(
        `export function Page() { return <><ServerDataTable preferenceKey="same" /><ServerDataTable preferenceKey="same" /></>; }`,
        "fixture.tsx",
      ),
    ).toEqual(['fixture.tsx:1 duplicate preferenceKey "same"']);

    const violations: string[] = [];
    for (const filePath of listFiles(routesDir, /\.tsx$/)) {
      violations.push(
        ...findMultiTablePreferenceKeyViolations(
          readFileSync(filePath, "utf8"),
          relative(srcDir, filePath),
        ),
      );
    }
    expect(violations).toEqual([]);
  });

  it("requires explicit id (or bound field attrs spread) on every <Checkbox>", () => {
    expect(findCheckboxesWithoutId(`<label><Checkbox checked /></label>`, "fixture.tsx")).toEqual([
      "fixture.tsx:1",
    ]);
    expect(
      findCheckboxesWithoutId(`<Checkbox id="opt-1" checked /><Checkbox {...attrs} />`, "ok.tsx"),
    ).toEqual([]);

    const violations: string[] = [];
    for (const filePath of listFiles(srcDir, /\.tsx$/)) {
      violations.push(
        ...findCheckboxesWithoutId(readFileSync(filePath, "utf8"), relative(srcDir, filePath)),
      );
    }
    expect(
      violations,
      "Pass an explicit id (paired with <label htmlFor>) or {...attrs} to every <Checkbox>",
    ).toEqual([]);
  });

  it("forbids browser native alert/confirm/prompt dialogs in admin source", () => {
    expect(
      findBrowserDialogCalls(
        `window.confirm("Leave?"); globalThis.alert("Hi"); self["prompt"]("Name"); confirm("Sure?");`,
        "fixture.tsx",
      ),
    ).toEqual([
      "fixture.tsx:1 (window.confirm)",
      "fixture.tsx:1 (globalThis.alert)",
      "fixture.tsx:1 (self.prompt)",
      "fixture.tsx:1 (confirm)",
    ]);
    expect(
      findBrowserDialogCalls(
        `function run(confirm: () => void) { confirm(); controller.confirm(); }`,
        "ok.tsx",
      ),
    ).toEqual([]);

    const violations: string[] = [];
    for (const filePath of listFiles(srcDir, /\.(ts|tsx)$/)) {
      violations.push(
        ...findBrowserDialogCalls(readFileSync(filePath, "utf8"), relative(srcDir, filePath)),
      );
    }
    expect(
      violations,
      "Use @tenson/ui ConfirmDialog / AlertDialog / toast instead of browser native dialogs (window.confirm / alert / prompt)",
    ).toEqual([]);
  });
});
