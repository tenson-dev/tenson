import { resolve } from "node:path";

import ts from "typescript";
import { expect, it } from "vitest";

import { checkContracts } from "./contracts";
import { checkDatabase } from "./database";
import { projectConfig } from "./typescript";
import { repoRoot } from "./workspaces";

it("reuses generated OpenAPI components in Admin", { timeout: 30_000 }, () => {
  const { options, files } = projectConfig("apps/admin");
  const program = ts.createProgram(files, options);
  const { errors, review } = checkContracts(program, "admin");
  if (review.length) console.warn(review.join("\n"));
  expect(errors).toEqual([]);
});

it(
  "distinguishes derived types, ambiguous shapes and aliased database calls",
  { timeout: 30_000 },
  () => {
    // 在内存中加入违规样例，使用工作区实际安装的 Zod、Drizzle 和数据库导出。
    const file = resolve(repoRoot, "apps/api/src/modules/example/fixture.ts");
    const code = `
    import { z } from "zod";
    import { ilike as match, sql } from "drizzle-orm";
    import { pgTable as define } from "drizzle-orm/pg-core";
    import { toContainsLikePattern as escape, runDatabaseMigrations as run } from "@workspace/db";

    export const filterSchema = z.object({name:z.string(),page:z.number().default(1)});
    interface Named { name:string }
    export interface Filter extends Named { page:number }
    export type Form = Readonly<{name:string;page?:number}>;
    export type Input = z.input<typeof filterSchema>;
    export type Output = Readonly<z.output<typeof filterSchema>>;
    export type Extended = Output & { id:string };

    declare const keyword: string;
    const pattern = keyword && escape(keyword);
    const column = sql.raw("name");
    if (pattern) match(column, pattern);
    match(column, escape(keyword));
    function toContainsLikePattern(text:string) {return text;}
    match(column, toContainsLikePattern(keyword));
    match(column, "%" + keyword + "%");
    define("example",{});
  `;
    const { options } = projectConfig("apps/api");
    const host = ts.createCompilerHost(options);
    host.readFile = (path) => (resolve(path) === file ? code : ts.sys.readFile(path));
    const program = ts.createProgram([file], options, host);
    const { errors, review } = checkContracts(program, "api");
    expect(errors).toEqual([
      expect.stringContaining("Filter 请复用 z.output<typeof filterSchema>"),
    ]);
    expect(review).toEqual([expect.stringContaining("Form 与 z.input<typeof filterSchema>")]);
    expect(checkDatabase(program)).toEqual([
      expect.stringContaining("迁移"),
      expect.stringContaining("matchesKeyword"),
      expect.stringContaining("matchesKeyword"),
      expect.stringContaining("Drizzle 表定义"),
    ]);
  },
);
