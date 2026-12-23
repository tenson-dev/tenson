import { skillPermissionFilter } from "@tenson/agent/server";
import { schema, type Database, type DatabaseTransaction } from "@tenson/db";
import { type AuthzSnapshot, hasPermissions, PERMISSIONS } from "@tenson/shared";
import { and, eq } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { recordAuditDiff } from "../../../middlewares/audit";
import { assertPermissionsWithinActorScope } from "../../authz/governance";
import { assertRegisteredAgents } from "../definitions/access";
import type { parseSkillBundle } from "./bundle";

const { agentSkills: table, agentSkillFiles: files } = schema;
type Skill = typeof table.$inferSelect;
type Bundle = ReturnType<typeof parseSkillBundle> & Pick<Skill, "sourceKind" | "sourceRef">;
type Governance = Pick<Skill, "agentIds" | "requiredPermissions" | "status">;

function auditSnapshot(row: Skill) {
  const {
    id,
    slug,
    name,
    requiredPermissions,
    agentIds,
    status,
    sourceKind,
    bundleSha256,
    fileCount,
    hasScripts,
  } = row;
  return {
    id,
    slug,
    name,
    requiredPermissions,
    agentIds,
    status,
    sourceKind,
    bundleSha256,
    fileCount,
    hasScripts,
    contentLength: row.contentMd.length,
  };
}

function checkScripts(actor: AuthzSnapshot, hasScripts: boolean) {
  if (
    hasScripts &&
    !hasPermissions(actor.permissions, actor.isSuperAdmin, [PERMISSIONS.AGENT_CODE_EXECUTE], "ALL")
  )
    throw DomainError.forbidden("errors.forbidden");
}

async function storeFiles(tx: DatabaseTransaction, skillId: number, entries: Bundle["files"]) {
  await tx.insert(files).values(entries.map((entry) => ({ ...entry, skillId })));
}

export async function install(
  db: Database,
  actor: AuthzSnapshot,
  { files: entries, ...bundle }: Bundle,
  governance: Governance,
) {
  const requiredPermissions = [...new Set(governance.requiredPermissions)];
  assertPermissionsWithinActorScope(actor, requiredPermissions);
  checkScripts(actor, bundle.hasScripts);
  const row = await db.transaction(async (tx) => {
    await assertRegisteredAgents(tx, governance.agentIds, actor);
    const [created] = await tx
      .insert(table)
      .values({ ...bundle, ...governance, requiredPermissions })
      .onConflictDoNothing()
      .returning();
    if (!created) throw DomainError.conflict("errors.conflict");
    await storeFiles(tx, created.id, entries);
    return created;
  });
  recordAuditDiff({ before: null, after: auditSnapshot(row) });
  return row;
}

async function lockSkill(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  slug: string,
  agentIds?: string[],
) {
  const scope = and(eq(table.slug, slug), skillPermissionFilter(actor.permissions));
  // Definition edits lock definitions first. Recheck the bindings when acquiring the Skill lock.
  const [current] = await tx
    .select({ id: table.id, agentIds: table.agentIds })
    .from(table)
    .where(scope);
  if (!current) throw DomainError.notFound("errors.notFound");
  await assertRegisteredAgents(tx, agentIds ?? current.agentIds, actor, current.agentIds);
  const [existing] = await tx
    .select()
    .from(table)
    .where(and(scope, eq(table.id, current.id), eq(table.agentIds, current.agentIds)))
    .for("update");
  if (!existing) throw DomainError.notFound("errors.notFound");
  return existing;
}

export async function removeSkill(db: Database, actor: AuthzSnapshot, slug: string) {
  const existing = await db.transaction(async (tx) => {
    const row = await lockSkill(tx, actor, slug, []);
    checkScripts(actor, row.hasScripts);
    await tx.delete(table).where(eq(table.id, row.id));
    return row;
  });
  recordAuditDiff({ before: auditSnapshot(existing), after: null });
}

export async function replace(
  db: Database,
  actor: AuthzSnapshot,
  slug: string,
  governance: Partial<Governance>,
  replacement?: Bundle,
  syncedFrom?: Pick<Skill, "id" | "sourceRef" | "bundleSha256">,
) {
  if (governance.requiredPermissions) {
    governance.requiredPermissions = [...new Set(governance.requiredPermissions)];
    assertPermissionsWithinActorScope(actor, governance.requiredPermissions);
  }
  const { existing, row } = await db.transaction(async (tx) => {
    const existing = await lockSkill(tx, actor, slug, governance.agentIds);
    checkScripts(actor, existing.hasScripts || !!replacement?.hasScripts);
    // 下载在事务外执行。锁定后拒绝覆盖期间被重装或替换的包，治理设置则以当前行为准。
    if (
      syncedFrom &&
      (syncedFrom.id !== existing.id ||
        syncedFrom.sourceRef !== existing.sourceRef ||
        syncedFrom.bundleSha256 !== existing.bundleSha256)
    )
      throw DomainError.conflict("errors.conflict");
    let changes: Partial<Skill> = governance;
    if (replacement) {
      const { files: entries, ...bundle } = replacement;
      changes = { ...bundle, ...governance };
      await tx.delete(files).where(eq(files.skillId, existing.id));
      await storeFiles(tx, existing.id, entries);
    }
    const [row] = await tx
      .update(table)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(table.id, existing.id))
      .returning();
    return { existing, row: row! };
  });
  recordAuditDiff({ before: auditSnapshot(existing), after: auditSnapshot(row) });
  return row;
}
