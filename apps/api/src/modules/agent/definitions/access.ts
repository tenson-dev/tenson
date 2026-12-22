import { z } from "@hono/zod-openapi";
import { schema, type Database, type DatabaseTransaction } from "@tenson/db";
import type { AuthzSnapshot } from "@tenson/shared";
import { and, eq, isNull, inArray, arrayOverlaps, or, sql } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";

export const agentSlug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const agentIds = z.array(agentSlug).refine((ids) => new Set(ids).size === ids.length);
const table = schema.agentDefinitions;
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
  return and(registeredFor(actor), eq(table.status, "active"));
}

export function allowsRole(actor: AuthzSnapshot, allowedRoleIds: number[]) {
  return (
    actor.isSuperAdmin ||
    !allowedRoleIds.length ||
    allowedRoleIds.some((id) => actor.roleIds.includes(id))
  );
}

export async function resolveAgent(db: Database, actor: AuthzSnapshot, slug: string) {
  const [row] = await db
    .select()
    .from(table)
    .where(and(eq(table.slug, slug), visibleTo(actor)));
  if (!row) throw DomainError.notFound("errors.notFound");
  return row;
}

export async function assertRegisteredAgents(
  tx: DatabaseTransaction,
  proposed: string[],
  actor: AuthzSnapshot,
  previous: string[] = [],
) {
  // Removing a binding requires the same access as adding it.
  const ids = [...new Set([...proposed, ...previous])];
  if (!ids.length) return;
  // Keep the selected definitions alive until the resource binding is committed.
  const rows = await tx
    .select({ allowedRoleIds: table.allowedRoleIds })
    .from(table)
    .where(and(isNull(table.deletedAt), inArray(table.slug, ids)))
    .orderBy(table.slug)
    .for("share");
  if (rows.length !== ids.length) throw DomainError.badRequest("errors.notFound");
  if (rows.some((row) => !allowsRole(actor, row.allowedRoleIds)))
    throw DomainError.forbidden("errors.forbidden");
}
