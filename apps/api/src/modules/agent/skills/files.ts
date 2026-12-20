import { assertSafeResourcePath } from "@tanstack/ai-skills";
import {
  departmentAuditPermissions,
  departmentAuditSkill,
  readDepartmentAuditFile,
  skillPermissionFilter,
} from "@tenson/agent/server";
import { type Database, schema } from "@tenson/db";
import type { PermissionCode } from "@tenson/shared";
import { and, eq, getTableColumns } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";

const { agentSkills: skills, agentSkillFiles: files } = schema;
const { skillId: _skillId, content: _content, ...metadata } = getTableColumns(files);
const order = { skill: 0, reference: 1, script: 2, asset: 3, other: 4 };

async function builtin(permissions: PermissionCode[]) {
  if (!departmentAuditPermissions.every((code) => permissions.includes(code)))
    throw DomainError.notFound("errors.notFound");
  return readDepartmentAuditFile();
}

function visible(slug: string, permissions: PermissionCode[]) {
  // Management includes disabled and unbound Skills so they can be reviewed before activation.
  return and(eq(skills.slug, slug), skillPermissionFilter(permissions));
}

export async function listSkillFiles(db: Database, permissions: PermissionCode[], slug: string) {
  if (slug === departmentAuditSkill) {
    const { content: _, ...file } = await builtin(permissions);
    return [file];
  }
  const rows = await db
    .select(metadata)
    .from(files)
    .innerJoin(skills, eq(skills.id, files.skillId))
    .where(visible(slug, permissions))
    .orderBy(files.path);
  if (!rows.length) throw DomainError.notFound("errors.notFound");
  return rows.sort((a, b) => order[a.kind] - order[b.kind]);
}

export async function readSkillFiles(
  db: Database,
  permissions: PermissionCode[],
  slug: string,
  path?: string,
) {
  if (path !== undefined) {
    try {
      assertSafeResourcePath(path);
    } catch {
      throw DomainError.badRequest("errors.skillUnsafePath");
    }
    if (/[\\:\0]/.test(path) || path.split("/").some((part) => !part || part === "."))
      throw DomainError.badRequest("errors.skillUnsafePath");
  }
  if (slug === departmentAuditSkill) {
    if (path !== undefined && path !== "SKILL.md") throw DomainError.notFound("errors.notFound");
    return [await builtin(permissions)];
  }
  const rows = await db
    .select({ ...metadata, content: files.content })
    .from(files)
    .innerJoin(skills, eq(skills.id, files.skillId))
    .where(and(visible(slug, permissions), path === undefined ? undefined : eq(files.path, path)))
    .orderBy(files.path);
  if (!rows.length) throw DomainError.notFound("errors.notFound");
  return rows;
}
