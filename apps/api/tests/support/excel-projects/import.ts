import {
  buildDataScopeFilter,
  type DbSelectable,
  isDeptInDataScope,
  withDataScope,
} from "@workspace/db";
import type { AuthzSnapshot } from "@workspace/shared";
import { and, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import { DomainError } from "../../../src/lib/errors";
import { recordAuditDiff } from "../../../src/middlewares/audit";
import type { ImportColumn, ImportDefinition } from "../../../src/modules/imports/service";
import { projectTranslator } from "./messages";
import { projectPermissions, projects } from "./model";

type ProjectKey = "code" | "name" | "remark" | "reference" | "source" | "priority" | "enabled";
type ProjectTarget = typeof projects.$inferSelect & { inScope: boolean };
type ProjectDefinition = ImportDefinition<ProjectKey, typeof projects.$inferInsert, ProjectTarget>;

const matchKeys = ["code"] as const;
const normalize = (value: string) => value.trim();
const name = z.string().trim().min(1).max(100);
const writable = z.object({
  name: name.optional(),
  remark: z.string().optional(),
  priority: z.coerce.number().int().min(0).max(100).optional(),
  enabled: z
    .enum(["是", "否", "true", "false"])
    .transform((value) => value === "是" || value === "true")
    .optional(),
});
const create = writable.extend({
  code: z.string().trim().min(1),
  name,
  reference: z.string().optional(),
  source: z.enum(["internal", "external"]).optional(),
});

function projectTargets(db: DbSelectable, actor: AuthzSnapshot) {
  const scope = and(eq(projects.deleted, false), buildDataScopeFilter(projects, actor));
  // Project codes are globally unique. A hidden match must be rejected before deciding to insert.
  return db
    .select({
      ...getTableColumns(projects),
      inScope: sql<boolean>`COALESCE((${scope}), false)`,
    })
    .from(projects);
}

export function createProjectImportDefinition(includeTestFields = false): ProjectDefinition {
  return {
    module: "projects",
    tag: "Projects",
    path: "/api/projects/import",
    permission: projectPermissions.import,
    policies: ["error", "skip", "update"],
    columns(locale) {
      const t = projectTranslator(locale);
      const unique = { normalize, repeated: (row: number) => t("repeated", { row }) };
      const columns: ImportColumn<ProjectKey>[] = [
        { key: "code", header: t("code"), required: true, textFormat: true, width: 18, unique },
        { key: "name", header: t("name"), required: true, width: 30 },
        { key: "remark", header: t("remark"), width: 40 },
      ];
      if (includeTestFields) {
        columns.push(
          { key: "reference", header: t("reference"), unique },
          { key: "source", header: t("source") },
          { key: "priority", header: t("priority") },
          { key: "enabled", header: t("enabled") },
        );
      }
      return columns;
    },
    reportName: (locale) => projectTranslator(locale)("report"),
    async template({ locale, policies }) {
      const t = projectTranslator(locale);
      return {
        fileName: t("template"),
        dataSheetName: t("title"),
        guidance: {
          code: { description: t("codeGuide"), example: "P001" },
          name: { description: t("nameGuide"), example: t("exampleName") },
          remark: { description: t("remarkGuide"), example: t("exampleRemark") },
          reference: { description: t("reference"), example: "R001" },
          source: { description: t("source"), example: "internal" },
          priority: { description: t("priority"), example: "0" },
          enabled: { description: t("enabled"), example: "false" },
        },
        extraNotes: policies.map((policy) => ({ title: t(policy), detail: t(`${policy}Guide`) })),
      };
    },
    matching: {
      keys: matchKeys,
      async load({ runtime, actor }, { candidates }) {
        return projectTargets(runtime.db, actor).where(
          or(
            inArray(projects.code, candidates("code")),
            inArray(projects.reference, candidates("reference")),
          ),
        );
      },
      update: {
        permission: projectPermissions.update,
        fields: includeTestFields ? ["name", "remark", "priority", "enabled"] : ["name", "remark"],
        validate({ locale }, cells, report) {
          const result = writable.safeParse(cells);
          if (result.success) return result.data;
          const t = projectTranslator(locale);
          for (const issue of result.error.issues) {
            const field = String(issue.path[0]);
            report(field, t(field === "name" ? "invalidName" : "invalidValue"));
          }
        },
      },
    },
    async preload({ runtime, actor, locale }) {
      const canCreate = await isDeptInDataScope(runtime.db, actor, actor.deptId, {
        allowOwnDeptForSelf: true,
      });
      const t = projectTranslator(locale);
      return ({ cells }, report) => {
        if (!canCreate) report("code", t("outsideScope"));
        const result = create.safeParse(
          Object.fromEntries(Object.entries(cells).filter(([, value]) => value !== "")),
        );
        if (!result.success) {
          for (const issue of result.error.issues) {
            const field = String(issue.path[0]);
            report(field, t(field === "name" ? "invalidName" : "invalidValue"));
          }
          return;
        }
        return { ...result.data, createdBy: actor.userId, deptId: actor.deptId };
      };
    },
    async commit(
      { runtime, actor, policy },
      { creates, matches, authorize, verifyMatches },
      result,
    ) {
      const conflict = () => DomainError.conflict("errors.importConflict");
      await runtime.db.transaction(async (tx) => {
        const current = await authorize(tx);
        if (
          creates.length &&
          !(await isDeptInDataScope(tx, current, actor.deptId, { allowOwnDeptForSelf: true }))
        )
          throw conflict();

        if (matches.length) {
          const references = matches.flatMap(({ unique }) => unique.get("reference") ?? []);
          // A read-only secondary value may have no row to lock. Serialize competing writers
          // only for this test field so no one can claim it between verification and commit.
          if (references.length) {
            await tx.execute(sql`LOCK TABLE ${projects} IN SHARE ROW EXCLUSIVE MODE`);
          }
          const locked = await projectTargets(tx, current)
            .where(
              or(
                inArray(
                  projects.id,
                  matches.map(({ target }) => target.id),
                ),
                inArray(projects.reference, references),
              ),
            )
            .orderBy(projects.id)
            .for("update");
          verifyMatches(locked);
        }

        const size = 200;
        for (let offset = 0; offset < creates.length; offset += size) {
          const batch = creates.slice(offset, offset + size);
          const inserted = await tx
            .insert(projects)
            .values(batch)
            .onConflictDoNothing()
            .returning({ id: projects.id });
          if (inserted.length !== batch.length) throw conflict();
        }

        const updates = matches.filter((row) => row.kind === "update");
        for (let offset = 0; offset < updates.length; offset += size) {
          const batch = updates
            .slice(offset, offset + size)
            .map(({ target, values }) => ({ target_id: target.id, ...values }));
          const updated = await tx
            .update(projects)
            .set({
              name: sql`COALESCE(changes.name, ${projects.name})`,
              remark: sql`COALESCE(changes.remark, ${projects.remark})`,
              priority: sql`COALESCE(changes.priority, ${projects.priority})`,
              enabled: sql`COALESCE(changes.enabled, ${projects.enabled})`,
            })
            .from(sql`jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
            AS changes(target_id bigint, name text, remark text, priority int, enabled boolean)`)
            .where(withDataScope(projects, current, eq(projects.id, sql`changes.target_id`)))
            .returning({ id: projects.id });
          if (updated.length !== batch.length) throw conflict();
        }
      });
      recordAuditDiff({
        before: null,
        after: { module: "projects", policy, status: "succeeded", ...result },
      });
    },
  };
}
