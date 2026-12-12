import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import type { schema } from "@workspace/db";
import ts from "typescript";
import { afterAll, assert, beforeAll, expect, it } from "vitest";

import { checkContracts } from "../../../../tests/architecture/contracts";
import { checkDatabase } from "../../../../tests/architecture/database";
import { projectConfig } from "../../../../tests/architecture/typescript";

const api = resolve(import.meta.dirname, "../..");
const src = resolve(api, "src") + sep;
const authz = resolve(src, "modules/authz") + sep;
const tables = [
  "sysUserRoles",
  "sysRolePermissions",
  "sysRoleDepartments",
] satisfies (keyof typeof schema)[];

let service: ts.LanguageService;
let program: ts.Program;

beforeAll(() => {
  // 共用一份编译器快照，避免每条架构规则重复加载 API 与 Drizzle 的类型图。
  const { options, files } = projectConfig("apps/api");
  files.push(...projectConfig("packages/db").files);
  service = ts.createLanguageService({
    ...ts.sys,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getCompilationSettings: () => options,
    getScriptFileNames: () => files,
    getScriptVersion: () => "0",
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    getScriptSnapshot(file) {
      const source = ts.sys.readFile(file);
      return source === undefined ? undefined : ts.ScriptSnapshot.fromString(source);
    },
  });
  program = service.getProgram()!;
}, 30_000);
afterAll(() => service.dispose());

it("reuses Zod contracts and Drizzle row types in the API", { timeout: 30_000 }, () => {
  const { errors, review } = checkContracts(program, "api");
  if (review.length) console.warn(review.join("\n"));
  expect(errors).toEqual([]);
});

it(
  "keeps Drizzle table definitions in the DB schema and escapes keyword patterns",
  { timeout: 30_000 },
  () => {
    expect(checkDatabase(program)).toEqual([]);
  },
);

it("keeps RBAC binding table access inside modules/authz", { timeout: 30_000 }, () => {
  // 从表的导出符号查找引用，识别别名、解构和 Drizzle 关系查询，忽略同名的业务字段。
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
  expect([...violations], "Use modules/authz/bindings for RBAC table access").toEqual([]);
});
