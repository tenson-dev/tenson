import {
  type Database,
  type DbSelectable,
  DEPT_TREE_ADVISORY_LOCK_KEY,
  schema,
} from "@workspace/db";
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

export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface RoleBindingsDetail {
  permissionCodes: string[];
  customDeptIds: number[];
}

export interface AuthzInvalidationQueue {
  user: (userId: string) => void;
  users: (userIds: readonly string[]) => void;
  /**
   * Resolves affected Users bound to `roleId` against **post-commit** database state.
   * If a transaction deletes `sys_user_roles` rows, capture those `userId`s pre-delete and call `users(...)`.
   */
  role: (roleId: number) => void;
  /**
   * Resolves affected Users inside `deptPath` against **post-commit** database state.
   * For subtree moves, pass the post-move `ltree` path; for deletions that cascade bindings, capture pre-delete `userId`s via `users(...)`.
   */
  deptSubtree: (deptPath: string) => void;
}

export interface AuthzTransactionOptions {
  /**
   * Acquires the PostgreSQL transaction-scoped advisory lock (`DEPT_TREE_ADVISORY_LOCK_KEY`)
   * before running the callback so Department `ltree` mutations never interleave.
   */
  lockDeptTree?: boolean;
}

export function authzSnapshotKey(userId: string): string {
  return `${AUTHZ_KEY_PREFIX}${userId}`;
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
  const [permRows, deptRows] = await Promise.all([
    db
      .select({
        roleId: schema.sysRolePermissions.roleId,
        code: schema.sysPermissions.code,
      })
      .from(schema.sysRolePermissions)
      .innerJoin(
        schema.sysPermissions,
        eq(schema.sysRolePermissions.permissionId, schema.sysPermissions.id),
      )
      .where(inArray(schema.sysRolePermissions.roleId, uniqueRoleIds)),
    db
      .select({
        roleId: schema.sysRoleDepartments.roleId,
        deptId: schema.sysRoleDepartments.deptId,
      })
      .from(schema.sysRoleDepartments)
      .where(inArray(schema.sysRoleDepartments.roleId, uniqueRoleIds)),
  ]);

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

  const bindingsByRole = await loadRoleBindingsByRoleId(db, roleIds);
  const permissionSet = new Set<PermissionCode>();
  const validCodeSet = new Set<string>(ALL_PERMISSION_CODES);

  for (const role of activeRoles) {
    const detail = bindingsByRole.get(role.id);
    if (!detail) continue;
    for (const code of detail.permissionCodes) {
      if (validCodeSet.has(code)) {
        permissionSet.add(code as PermissionCode);
      }
    }
  }

  const dataScopes: AuthzDataScopeRule[] = activeRoles.map((role) => ({
    roleId: role.id,
    roleCode: role.code,
    dataScope: role.dataScope,
    customDeptIds:
      role.dataScope === DATA_SCOPES.CUSTOM
        ? (bindingsByRole.get(role.id)?.customDeptIds ?? [])
        : [],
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
 * Manages per-User Authorization Snapshots in Redis (`authz:user:{userId}`) and transactional
 * governance boundaries, strictly decoupled from Better Auth Sessions so Role/Department/Permission
 * mutations invalidate authorization immediately post-commit without ending Sessions (ADR-0003).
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

    /**
     * Runs a PostgreSQL write transaction with optional Department-tree advisory locking and
     * flushes all registered Authorization Snapshot invalidations strictly AFTER commit.
     * Rolled-back transactions never touch Redis.
     */
    async withTransaction<T>(
      fn: (tx: DatabaseTransaction, invalidate: AuthzInvalidationQueue) => Promise<T>,
      options: AuthzTransactionOptions = {},
    ): Promise<T> {
      const queuedUserIds = new Set<string>();
      const queuedRoleIds = new Set<number>();
      const queuedDeptPaths = new Set<string>();

      const collector: AuthzInvalidationQueue = {
        user(userId) {
          if (userId) queuedUserIds.add(userId);
        },
        users(userIds) {
          for (const userId of userIds) {
            if (userId) queuedUserIds.add(userId);
          }
        },
        role(roleId) {
          queuedRoleIds.add(roleId);
        },
        deptSubtree(deptPath) {
          if (deptPath) queuedDeptPaths.add(deptPath);
        },
      };

      const result = await db.transaction(async (tx) => {
        if (options.lockDeptTree) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(${DEPT_TREE_ADVISORY_LOCK_KEY})`);
        }
        return fn(tx, collector);
      });

      const pendingQueries: Array<Promise<Array<{ userId: string }>>> = [];

      if (queuedRoleIds.size > 0) {
        pendingQueries.push(
          db
            .select({ userId: schema.sysUserRoles.userId })
            .from(schema.sysUserRoles)
            .where(inArray(schema.sysUserRoles.roleId, Array.from(queuedRoleIds))),
        );
      }

      for (const deptPath of queuedDeptPaths) {
        pendingQueries.push(
          db
            .select({ userId: schema.user.id })
            .from(schema.user)
            .innerJoin(schema.sysDepartments, eq(schema.user.deptId, schema.sysDepartments.id))
            .where(sql`${schema.sysDepartments.path} <@ ${deptPath}::ltree`),
        );
      }

      if (pendingQueries.length > 0) {
        const resolvedBatches = await Promise.all(pendingQueries);
        for (const batch of resolvedBatches) {
          for (const row of batch) {
            queuedUserIds.add(row.userId);
          }
        }
      }

      if (queuedUserIds.size > 0) {
        await invalidateUsers(Array.from(queuedUserIds));
      }

      return result;
    },
  };
}

export type AuthzService = ReturnType<typeof createAuthzService>;
