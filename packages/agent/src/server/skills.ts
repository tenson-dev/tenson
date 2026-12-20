import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { assertSafeResourcePath, parseSkill, type SkillSource } from "@tanstack/ai-skills";
import { type Database, schema } from "@tenson/db";
import { skillScriptLanguage, PERMISSIONS, type PermissionCode } from "@tenson/shared";
import { and, arrayContained, arrayContains, eq, inArray, ne, sql, type SQL } from "drizzle-orm";

export const departmentAuditSkill = "dept-audit-export";
export const departmentAuditPermissions = [
  PERMISSIONS.SYSTEM_USER_LIST,
  PERMISSIONS.SYSTEM_USER_EXPORT,
] as const;
const skills = schema.agentSkills;
const files = schema.agentSkillFiles;

// Only the packaged document is addressable. No model-supplied paths, resources or scripts.
export async function readDepartmentAuditFile() {
  const url = new URL(import.meta.resolve("#skills/dept-audit-export/SKILL.md"));
  const content = await readFile(url);
  return {
    path: "SKILL.md",
    kind: "skill",
    content,
    sha256: hash("sha256", content),
    sizeBytes: content.byteLength,
    isText: true,
  } as const;
}

export async function readDepartmentAuditSkill() {
  const file = await readDepartmentAuditFile();
  const raw = file.content.toString("utf8");
  const { metadata } = parseSkill(raw, { dirName: departmentAuditSkill, strict: true });
  return { raw, metadata, file };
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

export type RuntimeSkillSource = Omit<SkillSource, "listScripts"> & {
  listScripts: (
    name: string,
  ) => Promise<
    Array<
      | { path: string; executable: true }
      | { path: string; executable: false; reason: "no-runtime" | "unsupported-language" }
    >
  >;
};

export function runtimeSkillFilter(agentId: string, permissions: PermissionCode[]) {
  return and(
    eq(skills.status, "active"),
    ne(skills.slug, departmentAuditSkill),
    arrayContains(skills.agentIds, [agentId]),
    skillPermissionFilter(permissions),
  );
}

function dbSource(
  db: Database,
  agentId: string,
  permissions: PermissionCode[],
  scriptsEnabled: boolean,
): RuntimeSkillSource {
  const visible = runtimeSkillFilter(agentId, permissions);
  const resources = inArray(files.kind, ["reference", "asset"]);
  const scripts = eq(files.kind, "script");
  const accessible = (name: string, kind: SQL) => and(visible, eq(skills.slug, name), kind);
  async function paths(name: string, kind: SQL) {
    const rows = await db
      .select({ path: files.path })
      .from(files)
      .innerJoin(skills, eq(files.skillId, skills.id))
      .where(accessible(name, kind))
      .orderBy(files.path);
    return rows.map((row) => row.path);
  }
  async function read(name: string, path: string, kind: SQL) {
    assertSafeResourcePath(path);
    const [row] = await db
      .select({ content: files.content, isText: files.isText })
      .from(files)
      .innerJoin(skills, eq(files.skillId, skills.id))
      .where(and(accessible(name, kind), eq(files.path, path)));
    if (!row) throw new Error("FORBIDDEN");
    return row;
  }
  return {
    listResources: (name) => paths(name, resources),
    async readResource(name, path) {
      const { content, isText } = await read(name, path, resources);
      return isText ? content.toString("utf8") : new Uint8Array(content);
    },
    async listScripts(name) {
      return (await paths(name, scripts)).map((path) => {
        if (!scriptsEnabled) return { path, executable: false, reason: "no-runtime" };
        if (!skillScriptLanguage(path))
          return { path, executable: false, reason: "unsupported-language" };
        return { path, executable: true };
      });
    },
    async readScript(name, path) {
      return new Uint8Array((await read(name, path, scripts)).content);
    },
    async list() {
      const rows = await db
        .select({
          name: skills.slug,
          description: skills.description,
          license: skills.license,
          compatibility: skills.compatibility,
        })
        .from(skills)
        .where(visible)
        .orderBy(skills.slug);
      return rows.map(({ license, compatibility, ...item }) => ({
        ...item,
        ...(license !== null && { license }),
        ...(compatibility !== null && { compatibility }),
      }));
    },
    async load(name) {
      // Repeat the predicate in the body read: a procedure may be disabled or restricted mid-run.
      const [row] = await db
        .select({ body: skills.contentMd, raw: files.content })
        .from(skills)
        .leftJoin(files, and(eq(files.skillId, skills.id), eq(files.path, "SKILL.md")))
        .where(and(visible, eq(skills.slug, name)));
      if (!row) throw new Error("FORBIDDEN");
      return row.raw?.toString("utf8") ?? row.body;
    },
  };
}

export function createSkillSource(
  db: Database,
  agentId: string,
  permissions: PermissionCode[],
  includeDepartmentAudit = false,
  scriptsEnabled = false,
): RuntimeSkillSource {
  const code = codeSource(includeDepartmentAudit, permissions);
  const stored = dbSource(db, agentId, permissions, scriptsEnabled);
  return {
    ...stored,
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
