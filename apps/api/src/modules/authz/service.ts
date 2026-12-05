import { type Database, type DbSelectable, schema } from "@workspace/db";
import {
  ALL_PERMISSION_CODES,
  type AuthzDataScopeRule,
  type AuthzSnapshot,
  DATA_SCOPES,
  type PermissionCode,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

export const AUTHZ_SNAPSHOT_TTL_SECONDS = 3600;
const AUTHZ_KEY_PREFIX = "authz:user:";
const INVALIDATION_BATCH_SIZE = 500;

export function authzSnapshotKey(userId: string): string {
  return `${AUTHZ_KEY_PREFIX}${userId}`;
}

function isValidSnapshot(value: unknown, expectedUserId: string): value is AuthzSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AuthzSnapshot>;
  return (
    candidate.userId === expectedUserId &&
    typeof candidate.isSuperAdmin === "boolean" &&
    Array.isArray(candidate.permissions) &&
    Array.isArray(candidate.dataScopes) &&
    Array.isArray(candidate.roleIds) &&
    Array.isArray(candidate.roleCodes)
  );
}

/**
 * Loads a User's authoritative Authorization Snapshot directly from PostgreSQL (or an active tx),
 * bypassing Redis so governance checks inside write transactions never race with stale caches.
 */
export async function loadUserAuthzSnapshot(
  db: DbSelectable,
  userId: string,
): Promise<AuthzSnapshot> {
  const userRows = await db
    .select({
      userId: schema.user.id,
      deptId: schema.user.deptId,
      deptPath: schema.sysDepartments.path,
      deptName: schema.sysDepartments.name,
    })
    .from(schema.user)
    .leftJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
    .where(eq(schema.user.id, userId))
    .limit(1);

  const userRow = userRows[0];
  const deptId = userRow?.deptId ?? null;
  const deptPath = userRow?.deptPath ?? null;
  const deptName = userRow?.deptName ?? null;

  const activeRoles = await db
    .select({
      id: schema.sysRoles.id,
      code: schema.sysRoles.code,
      dataScope: schema.sysRoles.dataScope,
    })
    .from(schema.sysUserRoles)
    .innerJoin(schema.sysRoles, eq(schema.sysUserRoles.roleId, schema.sysRoles.id))
    .where(and(eq(schema.sysUserRoles.userId, userId), eq(schema.sysRoles.status, "active")));

  const roleIds = activeRoles.map((role) => role.id);
  const roleCodes = activeRoles.map((role) => role.code);
  const superAdminRole = activeRoles.find((role) => role.code === SUPER_ADMIN_ROLE_CODE);

  if (superAdminRole) {
    return {
      userId,
      deptId,
      deptPath,
      deptName,
      isSuperAdmin: true,
      roleIds,
      roleCodes,
      permissions: [...ALL_PERMISSION_CODES],
      dataScopes: [
        {
          roleId: superAdminRole.id,
          roleCode: superAdminRole.code,
          dataScope: DATA_SCOPES.ALL,
          customDeptIds: [],
        },
      ],
    };
  }

  if (activeRoles.length === 0) {
    return {
      userId,
      deptId,
      deptPath,
      deptName,
      isSuperAdmin: false,
      roleIds: [],
      roleCodes: [],
      permissions: [],
      dataScopes: [],
    };
  }

  const permissionRows = await db
    .select({ code: schema.sysPermissions.code })
    .from(schema.sysRolePermissions)
    .innerJoin(
      schema.sysPermissions,
      eq(schema.sysRolePermissions.permissionId, schema.sysPermissions.id),
    )
    .where(inArray(schema.sysRolePermissions.roleId, roleIds));

  const permissionSet = new Set<PermissionCode>();
  const validCodeSet = new Set<string>(ALL_PERMISSION_CODES);
  for (const row of permissionRows) {
    if (validCodeSet.has(row.code)) {
      permissionSet.add(row.code as PermissionCode);
    }
  }

  const customRoleIds = activeRoles
    .filter((role) => role.dataScope === DATA_SCOPES.CUSTOM)
    .map((role) => role.id);

  const customDeptsByRole = new Map<number, number[]>();
  if (customRoleIds.length > 0) {
    const roleDeptRows = await db
      .select({
        roleId: schema.sysRoleDepartments.roleId,
        deptId: schema.sysRoleDepartments.deptId,
      })
      .from(schema.sysRoleDepartments)
      .where(inArray(schema.sysRoleDepartments.roleId, customRoleIds));

    for (const row of roleDeptRows) {
      const list = customDeptsByRole.get(row.roleId);
      if (list) {
        list.push(row.deptId);
      } else {
        customDeptsByRole.set(row.roleId, [row.deptId]);
      }
    }
  }

  const dataScopes: AuthzDataScopeRule[] = activeRoles.map((role) => ({
    roleId: role.id,
    roleCode: role.code,
    dataScope: role.dataScope,
    customDeptIds:
      role.dataScope === DATA_SCOPES.CUSTOM ? (customDeptsByRole.get(role.id) ?? []) : [],
  }));

  return {
    userId,
    deptId,
    deptPath,
    deptName,
    isSuperAdmin: false,
    roleIds,
    roleCodes,
    permissions: Array.from(permissionSet).sort(),
    dataScopes,
  };
}

/**
 * Manages per-User Authorization Snapshots in Redis (`authz:user:{userId}`), strictly decoupled
 * from Better Auth Sessions so Role/Department/Permission mutations invalidate authorization
 * immediately without forcing Users to sign in again (ADR-0003).
 */
export function createAuthzService(db: Database, redis: Redis) {
  async function invalidateUsers(userIds: readonly string[]): Promise<number> {
    const uniqueIds = Array.from(new Set(userIds.filter((id) => id.length > 0)));
    if (uniqueIds.length === 0) {
      return 0;
    }

    let deleted = 0;
    for (let i = 0; i < uniqueIds.length; i += INVALIDATION_BATCH_SIZE) {
      const batch = uniqueIds.slice(i, i + INVALIDATION_BATCH_SIZE).map(authzSnapshotKey);
      deleted += await redis.del(...batch);
    }
    return deleted;
  }

  return {
    async getSnapshot(userId: string): Promise<AuthzSnapshot> {
      const key = authzSnapshotKey(userId);
      const cached = await redis.get(key);
      if (cached) {
        try {
          const parsed: unknown = JSON.parse(cached);
          if (isValidSnapshot(parsed, userId)) {
            return parsed;
          }
        } catch {
          // Corrupted cache entry: recompute from PostgreSQL below.
        }
      }

      const snapshot = await loadUserAuthzSnapshot(db, userId);
      await redis.set(key, JSON.stringify(snapshot), "EX", AUTHZ_SNAPSHOT_TTL_SECONDS);
      return snapshot;
    },

    async invalidateUser(userId: string): Promise<number> {
      return invalidateUsers([userId]);
    },

    invalidateUsers,

    async invalidateByRole(roleId: number): Promise<number> {
      const rows = await db
        .select({ userId: schema.sysUserRoles.userId })
        .from(schema.sysUserRoles)
        .where(eq(schema.sysUserRoles.roleId, roleId));
      return invalidateUsers(rows.map((row) => row.userId));
    },

    async invalidateByDeptSubtree(deptPath: string): Promise<number> {
      const rows = await db
        .select({ userId: schema.user.id })
        .from(schema.user)
        .innerJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
        .where(sql`${schema.sysDepartments.path} <@ ${deptPath}::ltree`);
      return invalidateUsers(rows.map((row) => row.userId));
    },
  };
}

export type AuthzService = ReturnType<typeof createAuthzService>;
