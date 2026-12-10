import {
  assertCanGovernTargetUser,
  assertDataScopeWithinActorScope,
  assertPermissionsWithinActorScope,
  buildDataScopeFilter,
  type Database,
  type DbSelectable,
  DEPT_TREE_ADVISORY_LOCK_KEY,
  schema,
  type TargetScopeAnchor,
  USER_DATA_SCOPE_COLS,
} from "@workspace/db";
import {
  ALL_PERMISSION_CODES,
  type AuthzDataScopeRule,
  type AuthzSnapshot,
  DATA_SCOPES,
  type DataScope,
  type PermissionCode,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";

import { DomainError } from "../../lib/errors";
import { createRedisJsonCache } from "../../lib/redis";
import { REDIS_KEY_PREFIXES } from "../../lib/redis-namespaces";

export const AUTHZ_SNAPSHOT_TTL_SECONDS = 3600;
const AUTHZ_KEY_PREFIX = REDIS_KEY_PREFIXES.authz;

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

export interface AuthzTransactionOptions<T = unknown> {
  /**
   * Acquires the PostgreSQL transaction-scoped advisory lock (`DEPT_TREE_ADVISORY_LOCK_KEY`)
   * before running the callback so Department `ltree` mutations never interleave.
   */
  lockDeptTree?: boolean;
  /** Captures committed changes before Authorization Snapshot invalidation. */
  afterCommit?: (result: T) => void;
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
      userId: schema.sysUsers.id,
      deptId: schema.sysUsers.deptId,
      deptPath: schema.sysDepartments.path,
      deptName: schema.sysDepartments.name,
    })
    .from(schema.sysUsers)
    .leftJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id))
    .where(eq(schema.sysUsers.id, userId))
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
 * Resolves all User IDs whose Department resides inside the `ltree` subtree rooted at `deptPath`.
 */
export async function findUserIdsInDeptSubtree(
  db: DbSelectable,
  deptPath: string,
): Promise<Array<{ userId: string }>> {
  return db
    .select({ userId: schema.sysUsers.id })
    .from(schema.sysUsers)
    .innerJoin(schema.sysDepartments, eq(schema.sysUsers.deptId, schema.sysDepartments.id))
    .where(sql`${schema.sysDepartments.path} <@ ${deptPath}::ltree`);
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

/**
 * Verifies that an existing target User row is visible within `actor`'s five-level Data Scope.
 * Throws `DomainError.forbidden` when outside scope.
 */
export async function assertUserInDataScope(
  db: DbSelectable,
  targetUserId: string,
  actor: AuthzSnapshot,
): Promise<void> {
  const scopeFilter = buildDataScopeFilter(USER_DATA_SCOPE_COLS, actor);
  if (!scopeFilter) return;

  const visible = await db
    .select({ id: schema.sysUsers.id })
    .from(schema.sysUsers)
    .where(and(eq(schema.sysUsers.id, targetUserId), scopeFilter))
    .limit(1);

  if (visible.length === 0) {
    throw DomainError.forbidden("errors.userOutsideDataScope");
  }
}

export interface GovernableTargetUser {
  id: string;
  username: string | null;
  name: string;
  banned: boolean;
  snapshot: AuthzSnapshot;
}

/**
 * Canonical 4-step target-User governance guard shared across User management and Online Session
 * force-revocation: verifies existence (404), Data Scope visibility (403), loads authoritative
 * Authorization Snapshot from PostgreSQL/tx, and enforces anti-privilege-escalation rules.
 */
export async function verifyTargetUserGovernable(
  db: DbSelectable,
  targetUserId: string,
  actor: AuthzSnapshot,
  options: {
    isImpersonation?: boolean;
    knownTargetUser?: {
      id: string;
      username: string | null;
      name: string;
      banned: boolean;
    };
    skipScopeCheck?: boolean;
  } = {},
): Promise<GovernableTargetUser> {
  let targetUser = options.knownTargetUser;
  if (!targetUser) {
    const [row] = await db
      .select({
        id: schema.sysUsers.id,
        username: schema.sysUsers.username,
        name: schema.sysUsers.name,
        banned: schema.sysUsers.banned,
      })
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, targetUserId))
      .limit(1);

    if (!row) {
      throw DomainError.notFound("errors.userNotFound");
    }
    targetUser = {
      id: row.id,
      username: row.username,
      name: row.name,
      banned: Boolean(row.banned),
    };
  }

  if (!options.skipScopeCheck) {
    await assertUserInDataScope(db, targetUserId, actor);
  }

  const snapshot = await loadUserAuthzSnapshot(db, targetUserId);
  await assertCanGovernTargetUser(db, actor, snapshot, options);

  return { ...targetUser, snapshot };
}

/**
 * Verifies in parallel that a non-Super-Admin actor is allowed to govern every Impersonation
 * operator attached to one or more target Sessions.
 */
export async function assertCanGovernImpersonators(
  db: DbSelectable,
  actor: AuthzSnapshot,
  operatorIds: Iterable<string | null | undefined>,
): Promise<void> {
  if (actor.isSuperAdmin) return;
  const uniqueIds = Array.from(
    new Set(Array.from(operatorIds).filter((id): id is string => Boolean(id))),
  );
  if (uniqueIds.length === 0) return;

  await Promise.all(
    uniqueIds.map(async (operatorId) => {
      const operatorSnapshot = await loadUserAuthzSnapshot(db, operatorId);
      await assertCanGovernTargetUser(db, actor, operatorSnapshot);
    }),
  );
}

export interface RoleGovernanceTarget {
  readonly code: string;
  readonly dataScope: DataScope;
}

export interface AssertRoleGovernableOptions {
  readonly anchor?: TargetScopeAnchor;
}

/**
 * Single anti-privilege-escalation gate for governing or assigning a Role.
 * Shared across Role CRUD, User CRUD, and bulk User Excel import so Permission subset checks,
 * Data Scope dominance checks, and `super_admin` guards never drift across entry points.
 */
export async function assertRoleGovernableByActor(
  db: DbSelectable,
  actor: AuthzSnapshot,
  role: RoleGovernanceTarget,
  bindings: RoleBindingsDetail | undefined,
  options: AssertRoleGovernableOptions = {},
): Promise<void> {
  if (actor.isSuperAdmin) {
    return;
  }

  if (role.code === SUPER_ADMIN_ROLE_CODE) {
    throw DomainError.forbidden("errors.assignSuperAdmin");
  }

  const rolePerms = bindings?.permissionCodes ?? [];
  const roleCustomDepts =
    role.dataScope === DATA_SCOPES.CUSTOM ? (bindings?.customDeptIds ?? []) : [];

  assertPermissionsWithinActorScope(actor, rolePerms);
  await assertDataScopeWithinActorScope(db, actor, role.dataScope, roleCustomDepts, options.anchor);
}

/**
 * Manages per-User Authorization Snapshots in Redis (`authz:user:{userId}`) and transactional
 * governance boundaries. Role, Department, and Permission changes invalidate the
 * Authorization Snapshot after commit because active Sessions do not carry authorization state.
 */
export function createAuthzService(db: Database, redis: Redis) {
  const snapshotCache = createRedisJsonCache<AuthzSnapshot>({
    redis,
    prefix: AUTHZ_KEY_PREFIX,
    defaultTtlSeconds: AUTHZ_SNAPSHOT_TTL_SECONDS,
    isValid: isValidSnapshot,
    label: "authz",
  });

  async function invalidateUsers(userIds: readonly string[]): Promise<number> {
    return snapshotCache.invalidate(...userIds);
  }

  return {
    async getSnapshot(userId: string): Promise<AuthzSnapshot> {
      return snapshotCache.getOrLoad(userId, async (normalizedUserId) => ({
        value: await loadUserAuthzSnapshot(db, normalizedUserId),
      }));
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
      const rows = await findUserIdsInDeptSubtree(db, deptPath);
      return invalidateUsers(rows.map((row) => row.userId));
    },

    /**
     * Runs a PostgreSQL write transaction with optional Department-tree advisory locking and
     * flushes all registered Authorization Snapshot invalidations strictly AFTER commit.
     * Rolled-back transactions never touch Redis.
     */
    async withTransaction<T>(
      fn: (tx: DatabaseTransaction, invalidate: AuthzInvalidationQueue) => Promise<T>,
      options: AuthzTransactionOptions<T> = {},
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
      options.afterCommit?.(result);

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
        pendingQueries.push(findUserIdsInDeptSubtree(db, deptPath));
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
