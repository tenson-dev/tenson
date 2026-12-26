import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { schema } from "@tenson/db";
import { isTable } from "drizzle-orm";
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

function tableReferences(names: string[], forbidden: (file: string) => boolean) {
  // 从表的导出符号查找引用，识别别名、解构和 Drizzle 关系查询，忽略同名的业务字段。
  const checker = program.getTypeChecker();
  const db = program.getSourceFile(fileURLToPath(import.meta.resolve("@tenson/db/schema")))!;
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(db)!);
  const violations = new Set<string>();
  for (const table of names) {
    const declaration = exports.find((symbol) => symbol.name === table)?.declarations?.[0];
    assert.isDefined(declaration, table);
    const refs = service.getReferencesAtPosition(db.fileName, declaration.getStart());
    assert.isDefined(refs, table);
    for (const { fileName, textSpan } of refs) {
      const file = resolve(fileName);
      if (!forbidden(file)) continue;
      const { line } = program
        .getSourceFile(fileName)!
        .getLineAndCharacterOfPosition(textSpan.start);
      violations.add(`${relative(api, file)}:${line + 1} — ${table}`);
    }
  }
  return [...violations];
}

it("keeps RBAC binding table access inside modules/authz", { timeout: 30_000 }, () => {
  const violations = tableReferences(
    tables,
    (file) => file.startsWith(src) && !file.startsWith(authz),
  );
  expect(violations, "Use modules/authz/bindings for RBAC table access").toEqual([]);
});

it(
  "keeps storage and attachments independent of Agent modules and tables",
  { timeout: 30_000 },
  () => {
    const roots = ["storage", "attachments"].map((name) => resolve(src, "modules", name) + sep);
    const generic = (file: string) => roots.some((root) => file.startsWith(root));
    const agent = resolve(src, "modules/agent") + sep;
    // Discover new tables automatically without banning unrelated schema constants.
    const names = Object.entries(schema)
      .filter(([name, value]) => name.startsWith("agent") && isTable(value))
      .map(([name]) => name);
    expect(names).toContain("agentAttachmentDrafts");
    const violations = tableReferences(names, generic);
    const files = program.getSourceFiles().filter((file) => generic(file.fileName));
    for (const root of roots)
      expect(files.some((file) => file.fileName.startsWith(root))).toBe(true);
    for (const file of files) {
      // Includes re-exports, type-only imports, require and literal dynamic imports.
      for (const specifier of ts.preProcessFile(file.text, true, true).importedFiles) {
        const name = specifier.fileName;
        const target = ts.resolveModuleName(
          name,
          file.fileName,
          program.getCompilerOptions(),
          ts.sys,
        ).resolvedModule;
        if (/^@tenson\/agent(?:\/|$)/u.test(name) || target?.resolvedFileName.startsWith(agent)) {
          const { line } = file.getLineAndCharacterOfPosition(specifier.pos);
          violations.push(`${relative(api, file.fileName)}:${line + 1} — ${name}`);
        }
      }
    }
    expect(violations, "Register domain contributors in the API composition root").toEqual([]);
  },
);
