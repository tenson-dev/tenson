import { z } from "@hono/zod-openapi";
import { schema, type Database, type DbSelectable } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import {
  and,
  eq,
  isNull,
  isNotNull,
  getTableColumns,
  inArray,
  arrayOverlaps,
  or,
  sql,
} from "drizzle-orm";

import { DomainError } from "../../../lib/errors";

export const agentSlug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const delegateSlugs = z.array(agentSlug).refine((ids) => new Set(ids).size === ids.length);
const table = schema.agentDefinitions;

export function chatConfig({
  modelId,
  api,
  reasoningEffort,
  fallbackModelIds,
  attemptTimeoutMs,
}: NonNullable<(typeof table.$inferSelect)["draft"]>) {
  return modelId && api
    ? { modelId, api, reasoningEffort, fallbackModelIds, attemptTimeoutMs }
    : null;
}

export function registeredFor(actor: AuthzSnapshot) {
  return and(
    isNull(table.deletedAt),
    actor.isSuperAdmin
      ? undefined
      : or(
          sql`cardinality(${table.allowedRoleIds}) = 0`,
          actor.roleIds.length ? arrayOverlaps(table.allowedRoleIds, actor.roleIds) : undefined,
        ),
  );
}

export function visibleTo(actor: AuthzSnapshot) {
  return and(registeredFor(actor), isNotNull(table.publishedVersionId), eq(table.status, "active"));
}

export function allowsRole(actor: AuthzSnapshot, allowedRoleIds: number[]) {
  return (
    actor.isSuperAdmin ||
    !allowedRoleIds.length ||
    allowedRoleIds.some((id) => actor.roleIds.includes(id))
  );
}

export async function resolveAgent(db: Database, actor: AuthzSnapshot, slug: string) {
  const [row] = await publishedAgents(db).where(and(eq(table.slug, slug), visibleTo(actor)));
  if (!row) throw DomainError.notFound("errors.notFound");
  return row;
}

const versions = schema.agentDefinitionVersions;
export function publishedAgents(db: DbSelectable) {
  // Keep the definition identity for threads and knowledge access. Never project draft data into a run.
  return db
    .select({
      ...getTableColumns(versions),
      id: table.id,
      slug: table.slug,
      name: table.name,
      description: table.description,
      isBuiltin: table.isBuiltin,
      status: table.status,
      allowedRoleIds: table.allowedRoleIds,
      publishedVersionId: versions.id,
    })
    .from(table)
    .innerJoin(versions, eq(versions.id, table.publishedVersionId));
}

export const boundAgents = z.array(
  z.object({ slug: agentSlug, name: z.string(), published: z.boolean(), draft: z.boolean() }),
);
export async function loadBindings(db: DbSelectable, actor: AuthzSnapshot) {
  const rows = await db
    .select({
      slug: table.slug,
      name: table.name,
      draft: table.draft,
      published: {
        skillIds: versions.skillIds,
        mcpServerIds: versions.mcpServerIds,
        knowledgeBaseIds: versions.knowledgeBaseIds,
        tools: versions.tools,
        departmentAuditSkill: versions.departmentAuditSkill,
      },
    })
    .from(table)
    .leftJoin(versions, eq(versions.id, table.publishedVersionId))
    .where(registeredFor(actor))
    .orderBy(table.slug);
  return (matches: (config: NonNullable<(typeof rows)[number]["published"]>) => boolean) =>
    rows.flatMap((row) => {
      const published = !!row.published && matches(row.published);
      const draft = !!row.draft && matches(row.draft);
      return published || draft ? [{ slug: row.slug, name: row.name, published, draft }] : [];
    });
}
export function mcpBinding(
  db: DbSelectable,
  actor: AuthzSnapshot,
  slug: string,
  definitionVersionId?: number,
) {
  // Intersect live published bindings with the run's pinned version so revocations apply
  // immediately without allowing an in-flight run to expand into newer version bindings.
  const published = inArray(
    schema.agentMcpServers.id,
    db
      .select({ id: sql<number>`unnest(${versions.mcpServerIds})` })
      .from(table)
      .innerJoin(versions, eq(versions.id, table.publishedVersionId))
      .where(and(eq(table.slug, slug), visibleTo(actor))),
  );
  if (definitionVersionId === undefined) return published;
  const pinned = inArray(
    schema.agentMcpServers.id,
    db
      .select({ id: sql<number>`unnest(${versions.mcpServerIds})` })
      .from(table)
      .innerJoin(
        versions,
        and(eq(versions.id, definitionVersionId), eq(versions.definitionId, table.id)),
      )
      .where(eq(table.slug, slug)),
  );
  return and(published, pinned);
}

// Resource edits may change behavior for existing consumers. Check after acquiring the
// resource lock, which is shared by publication, without rewriting version bindings.
export async function checkBoundRoles(
  db: DbSelectable,
  actor: AuthzSnapshot,
  key: "skillIds" | "mcpServerIds",
  id: number,
) {
  if (actor.isSuperAdmin) return;
  const rows = await db
    .select({ roles: table.allowedRoleIds })
    .from(table)
    .leftJoin(versions, eq(versions.id, table.publishedVersionId))
    .where(
      and(
        isNull(table.deletedAt),
        or(
          sql`${id}=ANY(${versions[key]})`,
          sql`(${table.draft}->${key}::text) @> ${JSON.stringify([id])}::jsonb`,
        ),
      ),
    );
  if (rows.some((row) => !allowsRole(actor, row.roles)))
    throw DomainError.forbidden("errors.forbidden");
}
