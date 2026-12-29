import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { assertSafeResourcePath, parseSkill, type SkillSource } from "@tanstack/ai-skills";
import { type Database, schema } from "@tenson/db";
import { skillScriptLanguage, type PermissionCode } from "@tenson/shared";
import { and, arrayContained, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";

const skills = schema.agentSkills;
const files = schema.agentSkillFiles;

async function packagedFile(url: URL) {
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

// Only a registered slug selects a packaged document. Model input never forms a file path.
export function packagedSkill(slug: string, requiredPermissions: readonly PermissionCode[]) {
  return {
    slug,
    requiredPermissions,
    allowed: (permissions: readonly PermissionCode[]) =>
      requiredPermissions.every((code) => permissions.includes(code)),
    async read() {
      const file = await packagedFile(new URL(import.meta.resolve(`#skills/${slug}/SKILL.md`)));
      const raw = file.content.toString("utf8");
      const { metadata } = parseSkill(raw, { dirName: slug, strict: true });
      return { file, raw, metadata };
    },
  };
}

export type BoundSkill = ReturnType<typeof packagedSkill> & { enabled: boolean };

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

export function storedSkillFilter(
  permissions: PermissionCode[],
  builtins: readonly { slug: string }[],
) {
  return and(
    skillPermissionFilter(permissions),
    notInArray(
      skills.slug,
      builtins.map(({ slug }) => slug),
    ),
  );
}

export function runtimeSkillFilter(
  agentId: string,
  permissions: PermissionCode[],
  builtins: readonly { slug: string }[],
  definitionVersionId?: number,
) {
  // Intersect live published skills with the run's pinned version: revocations take effect
  // immediately while later versions cannot expand an in-flight run's bound skills.
  const published = sql`${skills.id} IN (SELECT unnest(v.skill_ids) FROM ${schema.agentDefinitions} d
         JOIN ${schema.agentDefinitionVersions} v ON v.id = d.published_version_id
         WHERE d.slug = ${agentId} AND d.deleted_at IS NULL AND d.status = 'active')`;
  const pinned =
    definitionVersionId !== undefined
      ? sql`${skills.id} IN (SELECT unnest(v.skill_ids) FROM ${schema.agentDefinitions} d
         JOIN ${schema.agentDefinitionVersions} v ON v.id = ${definitionVersionId} AND v.definition_id = d.id
         WHERE d.slug = ${agentId} AND d.deleted_at IS NULL)`
      : undefined;
  return and(
    eq(skills.status, "active"),
    storedSkillFilter(permissions, builtins),
    published,
    pinned,
  );
}

function dbSource(
  db: Database,
  visible: SQL | undefined,
  scriptsEnabled: boolean,
): RuntimeSkillSource {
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
  builtins: readonly BoundSkill[] = [],
  scriptsEnabled = false,
  definitionVersionId?: number,
): RuntimeSkillSource {
  // Even an unbound or forbidden built-in reserves its name across all stored files.
  const stored = dbSource(
    db,
    runtimeSkillFilter(agentId, permissions, builtins, definitionVersionId),
    scriptsEnabled,
  );
  const available = builtins.filter((skill) => skill.enabled && skill.allowed(permissions));
  return {
    ...stored,
    async list() {
      const [code, rows] = await Promise.all([
        Promise.all(available.map(async (skill) => (await skill.read()).metadata)),
        stored.list(),
      ]);
      return [...code, ...rows];
    },
    async load(name) {
      const skill = available.find((item) => item.slug === name);
      return skill ? (await skill.read()).raw : stored.load(name);
    },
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
