import { z } from "@hono/zod-openapi";
import { type Database, toContainsLikePattern, withDataScope } from "@workspace/db";
import type { AuthzSnapshot } from "@workspace/shared";
import { and, asc, desc, eq, gt, ilike, inArray, lt, or, type SQL } from "drizzle-orm";

import { buildTimestampedExcelFileName } from "../../../src/modules/excel";
import { defineExportDefinition } from "../../../src/modules/exports/registry";
import { defineExportRequest } from "../../../src/modules/exports/schema";
import { projectTranslator } from "./messages";
import { projectBizType, projectPermissions, projects } from "./model";

const filters = z.strictObject({
  keyword: z.string().trim().optional(),
  sortBy: z.enum(["name", "code"]).default("code"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

const endpoint = {
  tag: "Projects",
  path: "/api/projects/export",
  permission: projectPermissions.export,
  bizType: projectBizType,
  ...defineExportRequest(filters, z.int().positive(), {
    project: ["code", "name"],
    name: ["name"],
    remark: ["remark"],
  }),
};

type Filters = z.output<typeof filters>;
type Project = Pick<typeof projects.$inferSelect, "id" | "code" | "name" | "remark">;

function projectFilter(input: Filters, actor: AuthzSnapshot, ids?: readonly number[]) {
  const pattern = input.keyword && toContainsLikePattern(input.keyword);
  return withDataScope(
    projects,
    actor,
    eq(projects.deleted, false),
    pattern ? or(ilike(projects.code, pattern), ilike(projects.name, pattern)) : undefined,
    ids && inArray(projects.id, ids),
  );
}

export const projectExport = {
  endpoint,
  createDefinition({ db }: { db: Database }) {
    return defineExportDefinition<Filters, Project>({
      ...endpoint,
      dictCodes: [],
      presentation({ locale, timezone }) {
        const t = projectTranslator(locale);
        const sheetName = t("projects");
        return {
          sheetName,
          buildFileName: (now) => buildTimestampedExcelFileName(sheetName, timezone, now),
          columns: [
            { key: "code", header: t("code"), width: 18, value: (row) => row.code },
            { key: "name", header: t("name"), width: 30, value: (row) => row.name },
            { key: "remark", header: t("remark"), width: 40, value: (row) => row.remark ?? "" },
          ],
        };
      },
      async countRows(input, actor, ids) {
        return db.$count(projects, projectFilter(input, actor, ids));
      },
      async *iterateBatches(input, actor, { batchSize = 200, selectedIds } = {}) {
        const filter = projectFilter(input, actor, selectedIds);
        const sort = projects[input.sortBy];
        const ascending = input.sortOrder === "asc";
        const order = ascending ? asc(sort) : desc(sort);
        const compare = ascending ? gt : lt;
        let after: SQL | undefined;
        while (true) {
          const rows = await db
            .select({
              id: projects.id,
              code: projects.code,
              name: projects.name,
              remark: projects.remark,
            })
            .from(projects)
            .where(and(filter, after))
            .orderBy(order, asc(projects.id))
            .limit(batchSize);
          if (!rows.length) return;
          yield rows;
          if (rows.length < batchSize) return;
          const last = rows.at(-1)!;
          const value = last[input.sortBy];
          // 同名项目按稳定 ID 升序接续，名称降序时也要保留同一组内的后续项目。
          after = or(compare(sort, value), and(eq(sort, value), gt(projects.id, last.id)));
        }
      },
    });
  },
};
