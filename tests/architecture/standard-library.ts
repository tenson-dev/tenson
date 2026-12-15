import ts from "typescript";

function promiseError(node: ts.NewExpression, nodeRuntime: boolean) {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "Promise") return;
  const executor = node.arguments?.[0];
  if (!executor || !(ts.isArrowFunction(executor) || ts.isFunctionExpression(executor))) return;
  const [resolve, reject] = executor.parameters.map((param) => param.name.getText());
  const { body } = executor;
  const expressions = ts.isBlock(body)
    ? body.statements.map((s) => (ts.isExpressionStatement(s) ? s.expression : undefined))
    : [body];
  const [first] = expressions;
  if (!first) return;

  // Only a bare wait is equivalent. A timer handle, a result value or cleanup changes the contract.
  if (
    nodeRuntime &&
    expressions.length === 1 &&
    ts.isCallExpression(first) &&
    ts.isIdentifier(first.expression) &&
    first.expression.text === "setTimeout" &&
    first.arguments.length === 2 &&
    first.arguments[0]?.getText() === resolve
  )
    return "纯等待请使用 node:timers/promises 的 setTimeout";

  if (
    expressions.every(
      (expr) =>
        expr &&
        ts.isBinaryExpression(expr) &&
        expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(expr.left) &&
        ts.isIdentifier(expr.right) &&
        (expr.right.text === resolve || expr.right.text === reject),
    )
  )
    return "仅向外传递 resolve 或 reject 时请使用 Promise.withResolvers()";
}

function entryOperand(node: ts.Expression): string {
  if (ts.isPropertyAccessExpression(node) && node.name.text === "href")
    return entryOperand(node.expression);
  if (
    ts.isCallExpression(node) &&
    node.arguments.length === 1 &&
    ["resolve", "fileURLToPath", "pathToFileURL"].includes(node.expression.getText())
  )
    return entryOperand(node.arguments[0]!);
  return node.getText();
}

function isInputSetter(node: ts.CallExpression) {
  if (node.expression.getText() !== "Object.getOwnPropertyDescriptor") return false;
  const [target, key] = node.arguments;
  if (!target || !key || !ts.isStringLiteral(key) || key.text !== "value") return false;
  if (
    !/^HTML(Input|TextArea|Select)Element\.prototype$/u.test(target.getText()) &&
    !(ts.isCallExpression(target) && target.expression.getText() === "Object.getPrototypeOf")
  )
    return false;
  const setter = ts.isNonNullExpression(node.parent) ? node.parent.parent : node.parent;
  if (!ts.isPropertyAccessExpression(setter) || setter.name.text !== "set") return false;
  const call = ts.isNonNullExpression(setter.parent) ? setter.parent.parent : setter.parent;
  return (
    ts.isPropertyAccessExpression(call) &&
    call.name.text === "call" &&
    ts.isCallExpression(call.parent)
  );
}

function isFormattedDate(value: ts.Expression) {
  const formatted = (expr: ts.Expression | undefined) =>
    expr && ts.isCallExpression(expr) && expr.expression.getText() === "formatDateTime";
  if (!ts.isIdentifier(value)) return formatted(value);
  // Follow only a local const. Mutable values and bindings from other scopes are ambiguous.
  const block = ts.findAncestor(value, (node) => ts.isBlock(node) || ts.isSourceFile(node));
  return block?.statements.some(
    (statement) =>
      ts.isVariableStatement(statement) &&
      (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
      statement.declarationList.declarations.some(
        (decl) => decl.name.getText() === value.text && formatted(decl.initializer),
      ),
  );
}

function callError(file: string, node: ts.CallExpression) {
  if (!ts.isPropertyAccessExpression(node.expression)) return;
  const { name, expression: receiver } = node.expression;
  const [first] = node.arguments;
  if (
    name.text === "getOwnPropertyDescriptor" &&
    /^(apps\/admin|packages\/ui)\/tests\//u.test(file) &&
    isInputSetter(node)
  )
    return "请使用 Testing Library 的 userEvent 或 fireEvent 修改输入值";
  if (!first || !ts.isStringLiteralLike(first)) return;
  if (
    file === "apps/api/tests/support/sse.ts" &&
    ["indexOf", "split"].includes(name.text) &&
    ["\n\n", "\r\n\r\n"].includes(first.text)
  )
    return "SSE 帧边界请交给 eventsource-parser 处理";
  if (
    name.text === "stubGlobal" &&
    ["alert", "confirm", "prompt"].includes(first.text) &&
    receiver.getText() === "vi" &&
    /^(apps\/(admin|web)|packages\/ui)\/tests\//u.test(file)
  )
    return "请使用 @workspace/ui 的 ConfirmDialog / AlertDialog / toast，不要 mock 浏览器原生弹窗";
  if (
    name.text === "stubGlobal" &&
    first.text === "fetch" &&
    receiver.getText() === "vi" &&
    /^apps\/admin\/tests\/components\/(attachments\/|system\/files\.test\.tsx$)/u.test(file)
  )
    return "附件与文件接口测试请使用 tests/support/api-server 的 MSW 处理器";
  if (
    name.text === "split" &&
    first.text === " " &&
    file.startsWith("apps/admin/src/") &&
    isFormattedDate(receiver)
  )
    return "请直接给 formatDateTime 指定格式，日期和时间的顺序取决于 Locale";
  if (
    file === "tooling/plop/naming.ts" &&
    name.text === "endsWith" &&
    ["s", "es", "ies"].includes(first.text)
  )
    return "英文单复数请使用 pluralize";
}

export function standardLibraryError(file: string, node: ts.Node) {
  if (ts.isCallExpression(node)) return callError(file, node);
  if (ts.isNewExpression(node)) {
    const nodeRuntime =
      /^(apps\/api\/|packages\/db\/|tooling\/|apps\/admin\/server\.mjs$)/u.test(file) ||
      file.includes("/tests/");
    return promiseError(node, nodeRuntime);
  }
  if (ts.isBinaryExpression(node)) {
    if (
      file === "tooling/plop/wiring.ts" &&
      node.operatorToken.kind === ts.SyntaxKind.MinusToken &&
      ts.isCallExpression(node.left) &&
      ts.isPropertyAccessExpression(node.left.expression) &&
      node.left.expression.name.text === "getEnd" &&
      ts.isNumericLiteral(node.right) &&
      node.right.text === "1"
    )
      return "生成器修改源码请用 ts-morph 操作节点，避免手算插入位置";
    if (
      node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
      node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
    ) {
      const operands = new Set([entryOperand(node.left), entryOperand(node.right)]);
      if (operands.has("process.argv[1]") && operands.has("import.meta.url"))
        return "模块入口判断请使用 import.meta.main";
    }
  }
}
