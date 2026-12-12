import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { schema } from "@workspace/db";
import ts from "typescript";
import { assert, expect, it } from "vitest";

const api = resolve(import.meta.dirname, "../..");
const src = resolve(api, "src") + sep;
const authz = resolve(src, "modules/authz") + sep;
const tables = [
  "sysUserRoles",
  "sysRolePermissions",
  "sysRoleDepartments",
] satisfies (keyof typeof schema)[];

it("keeps RBAC binding table access inside modules/authz", { timeout: 30_000 }, () => {
  const config = ts.getParsedCommandLineOfConfigFile(
    resolve(api, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  );
  assert.isDefined(config);
  const files = config.fileNames.filter((file) => resolve(file).startsWith(src));
  // 从表的导出符号查找引用，识别别名、解构和 Drizzle 关系查询，忽略同名的业务字段。
  const service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => config.options,
    getScriptFileNames: () => files,
    getScriptVersion: () => "0",
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptSnapshot(file) {
      const source = ts.sys.readFile(file);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
  });
  const program = service.getProgram()!;
  const checker = program.getTypeChecker();
  const db = program.getSourceFile(fileURLToPath(import.meta.resolve("@workspace/db/schema")))!;
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(db)!);
  const violations = new Set<string>();
  for (const table of tables) {
    const declaration = exports.find((symbol) => symbol.name === table)?.declarations?.[0];
    assert.isDefined(declaration, table);
    const refs = service.getReferencesAtPosition(db.fileName, declaration.getStart());
    assert.isDefined(refs, table);
    for (const { fileName, textSpan } of refs) {
      const file = resolve(fileName);
      if (!file.startsWith(src) || file.startsWith(authz)) continue;
      const { line } = program
        .getSourceFile(fileName)!
        .getLineAndCharacterOfPosition(textSpan.start);
      violations.add(`${relative(api, file)}:${line + 1} — ${table}`);
    }
  }
  service.dispose();
  expect([...violations], "Use modules/authz/bindings for RBAC table access").toEqual([]);
});
