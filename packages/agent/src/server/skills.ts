import { readFile } from "node:fs/promises";

import { parseSkill, type SkillSource } from "@tanstack/ai-skills";
import { type Database, schema } from "@tenson/db";
import { PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { and, arrayContained, arrayContains, eq, ne, sql } from "drizzle-orm";

export const departmentAuditSkill = "dept-audit-export";
export const departmentAuditPermissions = [
  PERMISSIONS.SYSTEM_USER_LIST,
  PERMISSIONS.SYSTEM_USER_EXPORT,
] as const;
const skills = schema.agentSkills;

// Only the packaged document is addressable. No model-supplied paths, resources or scripts.
export async function readDepartmentAuditSkill() {
  const url = new URL(import.meta.resolve("#skills/dept-audit-export/SKILL.md"));
  const raw = await readFile(url, "utf8");
  const { metadata } = parseSkill(raw, { dirName: departmentAuditSkill, strict: true });
  return { raw, metadata };
}

function codeSource(enabled: boolean, permissions: PermissionCode[]): SkillSource {
  const allowed = () =>
    enabled && departmentAuditPermissions.every((code) => permissions.includes(code));
  return {
    async list() {
      return allowed() ? [(await readDepartmentAuditSkill()).metadata] : [];
    },
    async load(name) {
      if (name !== departmentAuditSkill || !allowed()) throw new Error("FORBIDDEN");
      return (await readDepartmentAuditSkill()).raw;
    },
  };
}

export function skillPermissionFilter(permissions: PermissionCode[]) {
  return permissions.length ? arrayContained(skills.requiredPermissions, permissions) : sql`false`;
}

function dbSource(db: Database, agentId: string, permissions: PermissionCode[]): SkillSource {
  const visible = () =>
    and(
      eq(skills.status, "active"),
      ne(skills.slug, departmentAuditSkill),
      arrayContains(skills.agentIds, [agentId]),
      skillPermissionFilter(permissions),
    );
  return {
    async list() {
      return db
        .select({ name: skills.slug, description: skills.description })
        .from(skills)
        .where(visible())
        .orderBy(skills.slug);
    },
    async load(name) {
      // Repeat the predicate in the body read: a procedure may be disabled or restricted mid-run.
      const [row] = await db
        .select({ body: skills.contentMd })
        .from(skills)
        .where(and(visible(), eq(skills.slug, name)));
      if (!row) throw new Error("FORBIDDEN");
      return row.body;
    },
  };
}

export function createSkillSource(
  db: Database,
  agentId: string,
  permissions: PermissionCode[],
  includeDepartmentAudit = false,
): SkillSource {
  const code = codeSource(includeDepartmentAudit, permissions);
  const stored = dbSource(db, agentId, permissions);
  return {
    async list() {
      return (await Promise.all([code.list(), stored.list()])).flat();
    },
    load: (name) => (name === departmentAuditSkill ? code : stored).load(name),
  };
}

/**
 * Formats an explicitly selected, server-authorized Agent Skill for the current turn only.
 */
export function formatExplicitSkillSupplement(name: string, content: string): string {
  const escaped = content.replaceAll("</explicit_skill>", "\\u003c/explicit_skill\\u003e");
  return [
    `EXPLICITLY SELECTED SKILL (current turn only — follow "${name}" instructions within your authorized Permissions and Data Scope):`,
    `<explicit_skill name="${name}">`,
    escaped,
    "</explicit_skill>",
  ].join("\n");
}
