import {
  buildDataScopeFilter,
  type Database,
  type DbSelectable,
  filterDeptIdsInDataScope,
  schema,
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
import { type AuditDiffCapture, recordCommittedAuditDiff } from "../../middlewares/audit";
import {
  assertCanGovernTargetUsers,
  assertDataScopeWithinActorScope,
  assertPermissionsWithinActorScope,
  type TargetScopeAnchor,
} from "./governance";

export type { TargetScopeAnchor } from "./governance";

export const AUTHZ_SNAPSHOT_TTL_SECONDS = 3600;
const AUTHZ_KEY_PREFIX = REDIS_KEY_PREFIXES.authz;

export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface RoleBindingsDetail {
  permissionCodes: string[];
  customDeptIds: number[];
}

export async function insertUserRoleBindings(
  tx: DatabaseTransaction,
  bindings: readonly (typeof schema.sysUserRoles.$inferInsert)[],
): Promise<void> {
  const batchSize = 500;
  for (let offset = 0; offset < bindings.length; offset += batchSize) {
    await tx.insert(schema.sysUserRoles).values(bindings.slice(offset, offset + batchSize));
  }
}

export interface AuthzInvalidationQueue {
  user: (userId: string) => void;
  users: (userIds: readonly string[]) => void;
  role: (roleId: number) => Promise<number>;
  deptSubtree: (deptPath: string) => Promise<void>;
}

interface AuthzTransactionOptions<T> {
  audit?: (result: T) => AuditDiffCapture;
  statusCode?: number;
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

const users = schema.sysUsers;
const departments = schema.sysDepartments;

export const userRecordFields = {
  id: users.id,
  username: users.username,
  name: users.name,
  email: users.email,
  phoneEncrypted: users.phoneEncrypted,
  deptId: users.deptId,
  deptName: departments.name,
  banned: users.banned,
  banReason: users.banReason,
  createdBy: users.createdBy,
  createdAt: users.createdAt,
  updatedAt: users.updatedAt,
};

export async function loadUserRecord(
  db: DbSelectable,
  userId: string,
  options: { actor?: AuthzSnapshot; lock?: boolean } = {},
) {
  const [user] = await loadUserRecords(db, [userId], options);
  return user!;
}

async function loadUserRecords(
  db: DbSelectable,
  userIds: readonly string[],
  options: { actor?: AuthzSnapshot; lock?: boolean },
) {
  const scope = options.actor && buildDataScopeFilter(USER_DATA_SCOPE_COLS, options.actor);
  const query = db
    .select({
      ...userRecordFields,
      deptPath: departments.path,
      locale: users.locale,
      timezone: users.timezone,
      inScope: scope ? sql<boolean>`COALESCE((${scope}), false)` : sql<boolean>`true`,
    })
    .from(users)
    .leftJoin(departments, eq(users.deptId, departments.id))
    .where(inArray(users.id, userIds))
    // 与 Impersonation 一样按 ID 顺序锁定 User，避免重叠批次按勾选顺序互相等待。
    .orderBy(users.id);
  const records = options.lock ? await query.for("update", { of: users }) : await query;
  if (records.length !== userIds.length) throw DomainError.notFound("errors.userNotFound");
  if (records.some((user) => !user.inScope))
    throw DomainError.forbidden("errors.userOutsideDataScope");
  return records;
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

/** Loads the authoritative Authorization Snapshot from PostgreSQL, outside the Redis cache. */
export async function loadUserAuthzSnapshot(
  db: DbSelectable,
  userId: string,
  permissionCodes: readonly PermissionCode[] = ALL_PERMISSION_CODES,
): Promise<AuthzSnapshot> {
  const [user] = await db
    .select({ deptId: users.deptId, deptPath: departments.path, deptName: departments.name })
    .from(users)
    .leftJoin(departments, eq(users.deptId, departments.id))
    .where(eq(users.id, userId));
  const roles = await loadAssignedRoles(db, [userId]);
  return buildUserAuthzSnapshot(
    userId,
    user,
    roles,
    await loadActiveRoleBindings(db, roles),
    permissionCodes,
  );
}

type AssignedRoles = Awaited<ReturnType<typeof loadAssignedRoles>>;

function loadActiveRoleBindings(db: DbSelectable, roles: AssignedRoles) {
  return loadRoleBindingsByRoleId(
    db,
    roles
      .filter((role) => role.status === "active" && role.code !== SUPER_ADMIN_ROLE_CODE)
      .map((role) => role.id),
  );
}

function buildUserAuthzSnapshot(
  userId: string,
  department: Pick<AuthzSnapshot, "deptId" | "deptPath" | "deptName"> | undefined,
  roles: AssignedRoles,
  bindingsByRole: ReadonlyMap<number, RoleBindingsDetail>,
  permissionCodes: readonly PermissionCode[] = ALL_PERMISSION_CODES,
): AuthzSnapshot {
  const { deptId = null, deptPath = null, deptName = null } = department ?? {};
  const activeRoles = roles.filter((role) => role.status === "active");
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
      permissions: [...permissionCodes],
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

  const permissionSet = new Set<PermissionCode>();
  const validCodeSet = new Set<string>(permissionCodes);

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
async function findUserIdsInDeptSubtree(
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

/** Checks existence, Data Scope and authority with one target User lookup. */
export async function verifyTargetUserGovernable(
  db: DbSelectable,
  targetUserId: string,
  actor: AuthzSnapshot,
  options: { isImpersonation?: boolean; lock?: boolean } = {},
) {
  const [target] = await verifyTargetUsersGovernable(db, [targetUserId], actor, options);
  return target!;
}

export async function verifyTargetUsersGovernable(
  db: DbSelectable,
  targetUserIds: readonly string[],
  actor: AuthzSnapshot,
  options: { isImpersonation?: boolean; lock?: boolean },
) {
  const ids = [...new Set(targetUserIds)];
  const records = await loadUserRecords(db, ids, { actor, lock: options.lock });
  const assigned = await loadAssignedRoles(db, ids);
  const rolesByUser = Map.groupBy(assigned, (role) => role.userId);
  const bindings = await loadActiveRoleBindings(db, assigned);
  const targets = records.map((user) => {
    const roles = rolesByUser.get(user.id) ?? [];
    const snapshot = buildUserAuthzSnapshot(user.id, user, roles, bindings);
    return { ...user, roles, snapshot };
  });
  await assertCanGovernTargetUsers(
    db,
    actor,
    targets.map(({ snapshot }) => snapshot),
    options,
  );
  return targets;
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
      await assertCanGovernTargetUsers(db, actor, [operatorSnapshot]);
    }),
  );
}

export interface RoleGovernanceTarget {
  readonly code: string;
  readonly dataScope: DataScope;
}

export interface AssertRoleGovernableOptions {
  readonly anchor?: TargetScopeAnchor;
  readonly changingRole?: boolean;
  readonly proposed?: { dataScope: DataScope; bindings: RoleBindingsDetail };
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
  if (role.code === SUPER_ADMIN_ROLE_CODE) {
    if (options.changingRole) throw DomainError.forbidden("errors.superAdminRoleProtected");
    if (!actor.isSuperAdmin) throw DomainError.forbidden("errors.assignSuperAdmin");
  }
  if (actor.isSuperAdmin) return;

  const existing = { dataScope: role.dataScope, bindings };
  const scopes = options.proposed ? [existing, options.proposed] : [existing];
  for (const scope of scopes) {
    const permissions = scope.bindings?.permissionCodes ?? [];
    const departments =
      scope.dataScope === DATA_SCOPES.CUSTOM ? (scope.bindings?.customDeptIds ?? []) : [];
    assertPermissionsWithinActorScope(actor, permissions);
    const deptId = options.anchor?.targetDeptId;
    const allowed = await filterDeptIdsInDataScope(
      db,
      actor,
      deptId == null ? departments : [...departments, deptId],
    );
    assertDataScopeWithinActorScope(allowed, actor, scope.dataScope, departments, options.anchor);
  }
}

/**
 * Manages per-User Authorization Snapshots in Redis (`authz:user:{userId}`) and transactional
 * governance boundaries. Role, Department, and Permission changes invalidate the
 * Authorization Snapshot after commit because active Sessions do not carry authorization state.
 */
export function createAuthzService(
  db: Database,
  redis: Redis,
  permissionCodes?: readonly PermissionCode[],
) {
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
        value: await loadUserAuthzSnapshot(db, normalizedUserId, permissionCodes),
      }));
    },

    async getLockedSnapshot(tx: DatabaseTransaction, userId: string) {
      // User edits lock the User before replacing Role assignments. Role edits lock each
      // Role before changing its Permissions or Data Scope. Read the snapshot after both.
      const [user] = await tx
        .select({ deptId: users.deptId, banned: users.banned })
        .from(users)
        .where(eq(users.id, userId))
        .for("share");
      if (!user || user.banned || user.deptId === null) return;
      const [department] = await tx
        .select({ status: departments.status })
        .from(departments)
        .where(eq(departments.id, user.deptId))
        .for("share");
      if (department?.status !== "active") return;
      const assigned = await loadAssignedRoles(tx, [userId]);
      await tx
        .select({ id: schema.sysRoles.id })
        .from(schema.sysRoles)
        .where(
          inArray(
            schema.sysRoles.id,
            assigned.map(({ id }) => id),
          ),
        )
        .orderBy(schema.sysRoles.id)
        .for("share");
      return loadUserAuthzSnapshot(tx, userId, permissionCodes);
    },

    async invalidateUser(userId: string): Promise<number> {
      return invalidateUsers([userId]);
    },

    invalidateUsers,

    /** Captures affected Users while bindings still exist and flushes only after commit. */
    async withTransaction<T>(
      fn: (tx: DatabaseTransaction, invalidate: AuthzInvalidationQueue) => Promise<T>,
      options: AuthzTransactionOptions<T> = {},
    ): Promise<T> {
      const queued = new Set<string>();
      const result = await db.transaction(async (tx) => {
        return fn(tx, {
          user: (id) => {
            queued.add(id);
          },
          users: (ids) => {
            for (const id of ids) queued.add(id);
          },
          async role(roleId) {
            const rows = await tx
              .select({ userId: schema.sysUserRoles.userId })
              .from(schema.sysUserRoles)
              .where(eq(schema.sysUserRoles.roleId, roleId));
            for (const { userId } of rows) queued.add(userId);
            return rows.length;
          },
          async deptSubtree(path) {
            for (const { userId } of await findUserIdsInDeptSubtree(tx, path)) queued.add(userId);
          },
        });
      });
      if (options.audit) await recordCommittedAuditDiff(options.audit(result), options.statusCode);
      if (queued.size > 0) await invalidateUsers([...queued]);
      return result;
    },
  };
}

export type AuthzService = ReturnType<typeof createAuthzService>;
