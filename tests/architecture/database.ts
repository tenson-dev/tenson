import { resolve } from "node:path";

import ts from "typescript";

import { repoPath } from "./typescript";
import { repoRoot } from "./workspaces";

// 仅解析候选调用的类型，避免在架构检查中实例化每个查询构造器的泛型。
function candidate(expr: ts.Expression) {
  if (ts.isPropertyAccessExpression(expr))
    return ["pgTable", "table", "ilike"].includes(expr.name.text);
  return ts.isIdentifier(expr) || ts.isElementAccessExpression(expr) || ts.isCallExpression(expr);
}

export function checkDatabase(program: ts.Program) {
  const checker = program.getTypeChecker();
  const like = program.getSourceFile(resolve(repoRoot, "packages/db/src/like.ts"));
  const migration = program.getSourceFile(resolve(repoRoot, "packages/db/src/migrate.ts"));
  const errors: string[] = [];

  function escaped(expression: ts.Expression, seen = new Set<ts.Node>()): boolean {
    if (seen.has(expression)) return false;
    seen.add(expression);
    if (ts.isParenthesizedExpression(expression)) return escaped(expression.expression, seen);
    if (ts.isCallExpression(expression)) {
      const symbol = checker.getTypeAtLocation(expression.expression).getSymbol();
      return (
        symbol?.name === "toContainsLikePattern" &&
        !!like &&
        symbol.valueDeclaration?.getSourceFile() === like
      );
    }
    // 文件列表在多个列上复用 keyword && toContainsLikePattern(keyword) 的结果。
    if (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return escaped(expression.right, seen);
    }
    if (!ts.isIdentifier(expression)) return false;
    const variable = checker.getSymbolAtLocation(expression)?.valueDeclaration;
    return (
      !!variable &&
      ts.isVariableDeclaration(variable) &&
      !!variable.initializer &&
      !!(variable.parent.flags & ts.NodeFlags.Const) &&
      escaped(variable.initializer, seen)
    );
  }

  for (const source of program.getSourceFiles()) {
    const file = repoPath(source.fileName);
    if (!file.startsWith("apps/api/src/") && !file.startsWith("packages/db/src/")) continue;

    function report(node: ts.Node, reason: string) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      errors.push(`${file}:${line + 1} — ${reason}`);
    }

    function visit(node: ts.Node) {
      if (
        file.startsWith("apps/api/") &&
        (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
        (node.text === "migrateDatabase" || node.text === "runDatabaseMigrations")
      ) {
        const symbol = checker.getSymbolAtLocation(node);
        const target =
          symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        if (migration && target?.valueDeclaration?.getSourceFile() === migration) {
          report(node, "迁移由 packages/db 独立执行");
        }
      }
      if (ts.isCallExpression(node) && candidate(node.expression)) {
        // 以 Drizzle 声明为准，覆盖重命名、命名空间导入和 pgSchema().table。
        const symbol = checker.getTypeAtLocation(node.expression).getSymbol();
        const origin = symbol?.declarations?.[0]?.getSourceFile().fileName;
        if (origin?.includes("/drizzle-orm/")) {
          if (symbol?.name === "ilike" && (!node.arguments[1] || !escaped(node.arguments[1]))) {
            report(
              node,
              "关键词查询使用 matchesKeyword 或用 @workspace/db 的 toContainsLikePattern 构造 ilike 模式",
            );
          }
          if (symbol?.name === "PgTableFn" && !file.startsWith("packages/db/src/schema/")) {
            report(node, "Drizzle 表定义归 packages/db/src/schema");
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return errors;
}
