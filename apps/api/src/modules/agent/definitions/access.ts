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
export function visibleTo(actor: AuthzSnapshot) {
  return and(
    isNull(table.deletedAt),
    eq(table.status, "active"),
    actor.isSuperAdmin
      ? undefined
      : or(
          sql`cardinality(${table.allowedRoleIds}) = 0`,
          actor.roleIds.length ? arrayOverlaps(table.allowedRoleIds, actor.roleIds) : undefined,
        ),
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

export async function assertRegisteredAgents(tx: DatabaseTransaction, ids: string[]) {
  if (!ids.length) return;
  // Keep the selected definitions alive until the resource binding is committed.
  const rows = await tx
    .select({ slug: table.slug })
    .from(table)
    .where(and(isNull(table.deletedAt), inArray(table.slug, ids)))
    .orderBy(table.slug)
    .for("share");
  if (rows.length !== ids.length) throw DomainError.badRequest("errors.notFound");
}
