import { type DbSelectable, schema } from "@tenson/db";
import { type AuthzSnapshot, type PermissionCode, SUPER_ADMIN_ROLE_CODE } from "@tenson/shared";
import { and, count, eq, isNull, inArray, notInArray, or, sql } from "drizzle-orm";

import { DomainError } from "../../lib/errors";
import type { DatabaseTransaction } from "./service";

export interface RoleBindingsDetail {
  permissionCodes: string[];
  customDeptIds: number[];
}

/**
 * Batch-loads Permission codes and CUSTOM Department IDs grouped by `roleId`, shared across
 * Authorization Snapshot loading, Role hydration/validation, and User role-assignment governance.
 */
export async function loadRoleBindingsByRoleId(
  db: DbSelectable,
  roleIds: readonly number[],
): Promise<Map<number, RoleBindingsDetail>> {
  const result = new Map<number, RoleBindingsDetail>();
  if (roleIds.length === 0) return result;

  const uniqueRoleIds = Array.from(new Set(roleIds));
  // A caller may be using a single transaction connection for its authorization checks.
  const permRows = await db
    .select({
      roleId: schema.sysRolePermissions.roleId,
      code: schema.sysPermissions.code,
    })
    .from(schema.sysRolePermissions)
    .innerJoin(
      schema.sysPermissions,
      eq(schema.sysRolePermissions.permissionId, schema.sysPermissions.id),
    )
    .where(inArray(schema.sysRolePermissions.roleId, uniqueRoleIds));
  const deptRows = await db
    .select({
      roleId: schema.sysRoleDepartments.roleId,
      deptId: schema.sysRoleDepartments.deptId,
    })
    .from(schema.sysRoleDepartments)
    .where(inArray(schema.sysRoleDepartments.roleId, uniqueRoleIds));

  for (const roleId of uniqueRoleIds) {
    result.set(roleId, { permissionCodes: [], customDeptIds: [] });
  }
  for (const row of permRows) {
    result.get(row.roleId)?.permissionCodes.push(row.code);
  }
  for (const row of deptRows) {
    result.get(row.roleId)?.customDeptIds.push(row.deptId);
  }

  return result;
}

export async function countUsersByRoleId(db: DbSelectable, roleIds: readonly number[]) {
  const { roleId, userId } = schema.sysUserRoles;
  const rows = await db
    .select({ roleId, userCount: count(userId) })
    .from(schema.sysUserRoles)
    .where(inArray(roleId, roleIds))
    .groupBy(roleId);
  return new Map(rows.map((row) => [row.roleId, row.userCount]));
}

export function findUsersBoundToRole(db: DbSelectable, roleId: number) {
  return db
    .select({ userId: schema.sysUserRoles.userId })
    .from(schema.sysUserRoles)
    .where(eq(schema.sysUserRoles.roleId, roleId));
}

export async function hasUsersBoundToRole(db: DbSelectable, roleId: number) {
  const [user] = await findUsersBoundToRole(db, roleId).limit(1);
  return user !== undefined;
}

export async function loadAssignedRoles(db: DbSelectable, userIds: readonly string[]) {
  if (userIds.length === 0) return [];
  return db
    .select({
      userId: schema.sysUserRoles.userId,
      id: schema.sysRoles.id,
      code: schema.sysRoles.code,
      name: schema.sysRoles.name,
      dataScope: schema.sysRoles.dataScope,
      status: schema.sysRoles.status,
    })
    .from(schema.sysUserRoles)
    .innerJoin(schema.sysRoles, eq(schema.sysUserRoles.roleId, schema.sysRoles.id))
    .where(inArray(schema.sysUserRoles.userId, userIds));
}

/**
 * Returns the subset of `userIds` that currently hold an active Super Admin Role.
 */
export async function findActiveSuperAdminUserIds(
  db: DbSelectable,
  userIds: readonly string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: schema.sysUserRoles.userId })
    .from(schema.sysUserRoles)
    .innerJoin(schema.sysRoles, eq(schema.sysUserRoles.roleId, schema.sysRoles.id))
    .where(
      and(
        inArray(schema.sysUserRoles.userId, Array.from(new Set(userIds))),
        eq(schema.sysRoles.code, SUPER_ADMIN_ROLE_CODE),
        eq(schema.sysRoles.status, "active"),
      ),
    );
  return new Set(rows.map((row) => row.userId));
}

export async function assertSuperAdminRemains(
  tx: DatabaseTransaction,
  actor: AuthzSnapshot,
  targetIds: readonly string[],
  replacementRoleIds: readonly number[] = [],
) {
  // Target governance already forbids anyone else from modifying a Super Admin.
  if (!actor.isSuperAdmin) return;

  // Lock before either target User. Mutual removals touch different rows, and DELETE can
  // also update the other User's createdBy. A separate statement sees the previous commit.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('active-super-admin'))`);
  const { sysUsers: users, sysUserRoles: bindings, sysRoles: roles } = schema;
  const [remaining] = await tx
    .select({ id: users.id })
    .from(bindings)
    .innerJoin(users, eq(users.id, bindings.userId))
    .innerJoin(roles, eq(roles.id, bindings.roleId))
    .where(
      and(
        eq(roles.code, SUPER_ADMIN_ROLE_CODE),
        eq(roles.status, "active"),
        eq(users.banned, false),
        or(notInArray(users.id, [...targetIds]), inArray(roles.id, replacementRoleIds)),
      ),
    )
    .limit(1);
  if (!remaining) throw DomainError.conflict("errors.lastSuperAdmin");
}

/**
 * Returns all User IDs bound to Roles whose CUSTOM Data Scope references `deptId`.
 * Intended to be called before deleting a Department so affected Authorization Snapshots
 * can be invalidated after `ON DELETE CASCADE` removes `sys_role_departments` rows.
 */
export async function findUserIdsBoundToDeptCustomRoles(
  db: DbSelectable,
  deptId: number,
): Promise<string[]> {
  const rows = await db
    .select({ userId: schema.sysUserRoles.userId })
    .from(schema.sysRoleDepartments)
    .innerJoin(
      schema.sysUserRoles,
      eq(schema.sysRoleDepartments.roleId, schema.sysUserRoles.roleId),
    )
    .where(eq(schema.sysRoleDepartments.deptId, deptId));
  return rows.map((row) => row.userId);
}

type UserRoleBinding = typeof schema.sysUserRoles.$inferInsert;

export async function insertUserRoleBindings(
  tx: DatabaseTransaction,
  bindings: readonly UserRoleBinding[],
): Promise<void> {
  const batchSize = 500;
  for (let offset = 0; offset < bindings.length; offset += batchSize) {
    await tx.insert(schema.sysUserRoles).values(bindings.slice(offset, offset + batchSize));
  }
}

export async function replaceUserRoleBindings(
  tx: DatabaseTransaction,
  userId: string,
  roles: readonly Pick<schema.RoleRow, "id">[],
) {
  await tx.delete(schema.sysUserRoles).where(eq(schema.sysUserRoles.userId, userId));
  await insertUserRoleBindings(
    tx,
    roles.map(({ id }) => ({ userId, roleId: id })),
  );
}

// Repeated seeds must preserve any other Roles assigned to the initial Super Admin.
export async function seedUserRoleBinding(tx: DatabaseTransaction, binding: UserRoleBinding) {
  await tx.insert(schema.sysUserRoles).values(binding).onConflictDoNothing();
}

export async function writeRoleBindings(
  tx: DatabaseTransaction,
  roleId: number,
  {
    mode,
    permissionIds,
    customDeptIds,
  }: {
    mode: "create" | "replace";
    permissionIds?: readonly number[];
    customDeptIds?: readonly number[];
  },
) {
  // PATCH omits unchanged bindings. An explicit empty list removes all bindings of that kind.
  if (permissionIds !== undefined) {
    if (mode === "replace") {
      await tx
        .delete(schema.sysRolePermissions)
        .where(eq(schema.sysRolePermissions.roleId, roleId));
    }
    if (permissionIds.length > 0) {
      await tx
        .insert(schema.sysRolePermissions)
        .values(permissionIds.map((permissionId) => ({ roleId, permissionId })));
    }
  }
  if (customDeptIds !== undefined) {
    if (mode === "replace") {
      await tx
        .delete(schema.sysRoleDepartments)
        .where(eq(schema.sysRoleDepartments.roleId, roleId));
    }
    if (customDeptIds.length > 0) {
      await tx
        .insert(schema.sysRoleDepartments)
        .values(customDeptIds.map((deptId) => ({ roleId, deptId })));
    }
  }
}

export async function findActiveHumanUserIdsWithPermission(
  db: DbSelectable,
  ...permissionsToCheck: [PermissionCode, ...PermissionCode[]]
) {
  const {
    sysUsers: users,
    sysUserRoles: bindings,
    sysRoles: roles,
    sysRolePermissions: grants,
    sysPermissions: permissions,
  } = schema;
  // Super Admins bypass grants, so a Role without explicit permissions must still qualify.
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(bindings, eq(users.id, bindings.userId))
    .innerJoin(roles, eq(bindings.roleId, roles.id))
    .where(
      and(
        isNull(users.deletedAt),
        eq(users.banned, false),
        eq(users.serviceAccount, false),
        eq(roles.status, "active"),
        or(
          eq(roles.code, SUPER_ADMIN_ROLE_CODE),
          inArray(
            roles.id,
            db
              .select({ roleId: grants.roleId })
              .from(grants)
              .innerJoin(permissions, eq(grants.permissionId, permissions.id))
              .where(inArray(permissions.code, permissionsToCheck)),
          ),
        ),
      ),
    )
    .groupBy(users.id);
  return rows.map((row) => row.id);
}
