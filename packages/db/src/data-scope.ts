import {
  type AuthzSnapshot,
  DATA_SCOPES,
  type DataScope,
  isLtreeDescendantOrEqual,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type { Database } from "./client";
import { user } from "./schema/auth";
import { sysDepartments } from "./schema/departments";
import { sysFiles } from "./schema/files";

export const DEPT_TREE_ADVISORY_LOCK_KEY = 738201941;

export type DbSelectable = Pick<Database, "select">;

export interface DataScopeColumns {
  deptId: PgColumn;
  createdBy: PgColumn;
}

/** Canonical Data Scope column mapping for `user` queries and mutations. */
export const USER_DATA_SCOPE_COLS: DataScopeColumns = {
  deptId: user.deptId,
  createdBy: user.createdBy,
};

/** Canonical Data Scope column mapping for `sys_files` queries and controlled downloads. */
export const FILE_DATA_SCOPE_COLS: DataScopeColumns = {
  deptId: sysFiles.deptId,
  createdBy: sysFiles.createdBy,
};

/**
 * Builds a type-safe SQL predicate matching rows whose `deptIdCol` falls anywhere inside
 * the Department `ltree` subtree rooted at `rootPath` (inclusive).
 */
export function buildDeptSubtreeFilter(deptIdCol: PgColumn, rootPath: string): SQL {
  return sql`${deptIdCol} IN (SELECT ${sysDepartments.id} FROM ${sysDepartments} WHERE ${sysDepartments.path} <@ ${rootPath}::ltree)`;
}

/**
 * Resolves a Department ID into an `ltree` subtree filter predicate for `deptIdCol`.
 * Returns `null` when the Department ID does not exist (callers should short-circuit to empty results).
 */
export async function resolveDeptSubtreeFilter(
  db: DbSelectable,
  deptIdCol: PgColumn,
  deptId: number,
): Promise<SQL | null> {
  const [dept] = await db
    .select({ path: sysDepartments.path })
    .from(sysDepartments)
    .where(eq(sysDepartments.id, deptId))
    .limit(1);

  if (!dept) {
    return null;
  }

  return buildDeptSubtreeFilter(deptIdCol, dept.path);
}

export interface TargetScopeAnchor {
  targetDeptId?: number | null;
  targetDeptPath?: string | null;
  targetUserId?: string;
}

export class AuthorizationGuardError extends Error {
  readonly code: "FORBIDDEN" | "CONFLICT" | "VALIDATION_ERROR";

  constructor(code: "FORBIDDEN" | "CONFLICT" | "VALIDATION_ERROR", message: string) {
    super(message);
    this.name = "AuthorizationGuardError";
    this.code = code;
  }
}

export { isLtreeDescendantOrEqual };

/**
 * Checks whether an operator's Data Scope governs the ENTIRE Department subtree rooted at
 * `targetRootPath` (including all existing and future descendants).
 *
 * Unlike `isDeptInDataScope` (which matches a single Department node via `DEPT`/`CUSTOM`),
 * subtree governance requires `Super Admin`, `ALL`, or `DEPT_AND_CHILD` with `targetRootPath <@ actor.deptPath`.
 */
export function isSubtreeInDataScope(authz: AuthzSnapshot, targetRootPath: string): boolean {
  if (authz.isSuperAdmin) {
    return true;
  }
  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return true;
  }
  const hasSubtreeScope = authz.dataScopes.some(
    (rule) => rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD,
  );
  if (hasSubtreeScope && authz.deptPath && authz.deptPath.length > 0) {
    return isLtreeDescendantOrEqual(targetRootPath, authz.deptPath);
  }
  return false;
}

/**
 * Composes a type-safe Drizzle SQL filter enforcing five-level Data Scope (ADR-0004).
 *
 * Invariants:
 * - Super Admin or any active `ALL` Role -> `undefined` (unrestricted).
 * - Multiple active Roles -> logical OR union across all valid clauses.
 * - No active Roles, empty `CUSTOM` dept list, or abnormal null `deptId`/`deptPath` on dept-scoped
 *   Roles with no other valid clause -> Fail-Closed (`1 = 0`).
 * - Apply uniformly to both reads (`SELECT`) and mutations (`UPDATE` / `DELETE`).
 */
export function buildDataScopeFilter(
  cols: DataScopeColumns,
  authz: AuthzSnapshot,
): SQL | undefined {
  if (authz.isSuperAdmin) {
    return undefined;
  }

  if (authz.dataScopes.length === 0) {
    return sql`1 = 0`;
  }

  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return undefined;
  }

  const exactDeptIds = new Set<number>();
  let includeDeptAndChild = false;
  let includeSelf = false;

  for (const rule of authz.dataScopes) {
    switch (rule.dataScope) {
      case DATA_SCOPES.CUSTOM:
        for (const deptId of rule.customDeptIds) {
          exactDeptIds.add(deptId);
        }
        break;
      case DATA_SCOPES.DEPT:
        if (authz.deptId !== null) {
          exactDeptIds.add(authz.deptId);
        }
        break;
      case DATA_SCOPES.DEPT_AND_CHILD:
        if (authz.deptPath !== null && authz.deptPath.length > 0) {
          includeDeptAndChild = true;
        }
        break;
      case DATA_SCOPES.SELF:
        includeSelf = true;
        break;
      default:
        break;
    }
  }

  const clauses: SQL[] = [];

  if (exactDeptIds.size > 0) {
    clauses.push(inArray(cols.deptId, Array.from(exactDeptIds)));
  }

  if (includeDeptAndChild && authz.deptPath) {
    clauses.push(buildDeptSubtreeFilter(cols.deptId, authz.deptPath));
  }

  if (includeSelf) {
    clauses.push(eq(cols.createdBy, authz.userId));
  }

  if (clauses.length === 0) {
    return sql`1 = 0`;
  }

  if (clauses.length === 1) {
    return clauses[0];
  }

  return or(...clauses);
}

/**
 * Convenience combinator appending `buildDataScopeFilter` onto existing WHERE predicates.
 */
export function withDataScope(
  cols: DataScopeColumns,
  authz: AuthzSnapshot,
  ...predicates: Array<SQL | undefined>
): SQL | undefined {
  const scopeFilter = buildDataScopeFilter(cols, authz);
  const defined = [...predicates, scopeFilter].filter((item): item is SQL => item !== undefined);
  if (defined.length === 0) return undefined;
  if (defined.length === 1) return defined[0];
  return and(...defined);
}

/**
 * Batch-checks whether every `targetDeptIds` entry falls inside `authz`'s department Data Scope
 * in at most ONE SQL query, returning the first out-of-scope department ID (or `null` if all pass).
 */
async function findFirstOutOfScopeDeptId(
  db: DbSelectable,
  authz: AuthzSnapshot,
  targetDeptIds: readonly number[],
): Promise<number | null> {
  if (targetDeptIds.length === 0 || authz.isSuperAdmin) {
    return null;
  }
  if (authz.dataScopes.length === 0) {
    return targetDeptIds[0] ?? null;
  }
  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return null;
  }

  const directAllowedIds = new Set<number>();
  for (const rule of authz.dataScopes) {
    if (rule.dataScope === DATA_SCOPES.CUSTOM) {
      for (const id of rule.customDeptIds) {
        directAllowedIds.add(id);
      }
    } else if (rule.dataScope === DATA_SCOPES.DEPT && authz.deptId !== null) {
      directAllowedIds.add(authz.deptId);
    }
  }

  const pendingSubtreeIds: number[] = [];
  for (const deptId of targetDeptIds) {
    if (!directAllowedIds.has(deptId)) {
      pendingSubtreeIds.push(deptId);
    }
  }
  if (pendingSubtreeIds.length === 0) {
    return null;
  }

  const hasSubtreeScope = authz.dataScopes.some(
    (rule) => rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD,
  );
  if (!hasSubtreeScope || !authz.deptPath) {
    return pendingSubtreeIds[0] ?? null;
  }

  const uniquePending = Array.from(new Set(pendingSubtreeIds));
  const matchedRows = await db
    .select({ id: sysDepartments.id })
    .from(sysDepartments)
    .where(
      and(
        inArray(sysDepartments.id, uniquePending),
        sql`${sysDepartments.path} <@ ${authz.deptPath}::ltree`,
      ),
    );
  const matchedSet = new Set(matchedRows.map((row) => row.id));
  for (const deptId of pendingSubtreeIds) {
    if (!matchedSet.has(deptId)) {
      return deptId;
    }
  }
  return null;
}

/**
 * Checks whether a target Department ID is writable/reachable within an operator's Data Scope
 * (used when creating Users in a Department, transferring Users, or configuring `CUSTOM` Roles).
 */
export async function isDeptInDataScope(
  db: DbSelectable,
  authz: AuthzSnapshot,
  targetDeptId: number,
  options: { allowOwnDeptForSelf?: boolean } = {},
): Promise<boolean> {
  if (authz.isSuperAdmin) {
    return true;
  }

  if (authz.dataScopes.length === 0) {
    return false;
  }

  if (authz.dataScopes.some((rule) => rule.dataScope === DATA_SCOPES.ALL)) {
    return true;
  }

  for (const rule of authz.dataScopes) {
    if (rule.dataScope === DATA_SCOPES.CUSTOM && rule.customDeptIds.includes(targetDeptId)) {
      return true;
    }
    if (
      rule.dataScope === DATA_SCOPES.DEPT &&
      authz.deptId !== null &&
      authz.deptId === targetDeptId
    ) {
      return true;
    }
    if (
      options.allowOwnDeptForSelf &&
      rule.dataScope === DATA_SCOPES.SELF &&
      authz.deptId !== null &&
      authz.deptId === targetDeptId
    ) {
      return true;
    }
  }

  const hasSubtreeScope = authz.dataScopes.some(
    (rule) => rule.dataScope === DATA_SCOPES.DEPT_AND_CHILD,
  );
  if (hasSubtreeScope && authz.deptPath) {
    const match = await db
      .select({ id: sysDepartments.id })
      .from(sysDepartments)
      .where(
        and(
          eq(sysDepartments.id, targetDeptId),
          sql`${sysDepartments.path} <@ ${authz.deptPath}::ltree`,
        ),
      )
      .limit(1);
    return match.length > 0;
  }

  return false;
}

/**
 * Anti-privilege-escalation guard: built-in `super_admin` Role cannot be modified, disabled, or deleted.
 */
export function assertNotSuperAdminRole(roleCode: string): void {
  if (roleCode === SUPER_ADMIN_ROLE_CODE) {
    throw new AuthorizationGuardError(
      "FORBIDDEN",
      "Built-in super_admin role cannot be modified, disabled, or deleted",
    );
  }
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot modify, disable, delete, reset password,
 * assign roles to, or impersonate a Super Admin. Nobody may impersonate a Super Admin.
 */
export function assertCanMutateTargetUser(
  actor: AuthzSnapshot,
  targetIsSuperAdmin: boolean,
  options: { isImpersonation?: boolean } = {},
): void {
  if (options.isImpersonation && targetIsSuperAdmin) {
    throw new AuthorizationGuardError("FORBIDDEN", "Super Admin users cannot be impersonated");
  }
  if (targetIsSuperAdmin && !actor.isSuperAdmin) {
    throw new AuthorizationGuardError(
      "FORBIDDEN",
      "Non-super-admin users cannot modify, disable, or delete a Super Admin",
    );
  }
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot grant Permissions they do not hold.
 */
export function assertPermissionsWithinActorScope(
  actor: AuthzSnapshot,
  requestedPermissions: readonly string[],
): void {
  if (actor.isSuperAdmin) {
    return;
  }
  const heldSet = new Set<string>(actor.permissions);
  const unauthorized = requestedPermissions.filter((code) => !heldSet.has(code));
  if (unauthorized.length > 0) {
    throw new AuthorizationGuardError(
      "FORBIDDEN",
      `Cannot grant permissions outside your own scope: ${unauthorized.join(", ")}`,
    );
  }
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot configure or assign a Data Scope
 * broader than their own effective Data Scope.
 *
 * When `anchor` specifies the target User's Department (`targetDeptId` / `targetDeptPath`),
 * `DEPT_AND_CHILD` and `DEPT` scopes are verified against the anchored subtree/node so an
 * operator holding `DEPT_AND_CHILD` at a leaf + `CUSTOM([Root])` cannot escalate by assigning
 * a `DEPT_AND_CHILD` Role to a User placed in `Root`.
 */
export async function assertDataScopeWithinActorScope(
  db: DbSelectable,
  actor: AuthzSnapshot,
  targetScope: DataScope,
  targetCustomDeptIds: readonly number[] = [],
  anchor?: TargetScopeAnchor,
): Promise<void> {
  if (actor.isSuperAdmin) {
    return;
  }

  const actorScopes = new Set(actor.dataScopes.map((rule) => rule.dataScope));
  if (actorScopes.has(DATA_SCOPES.ALL)) {
    return;
  }

  switch (targetScope) {
    case DATA_SCOPES.ALL:
      throw new AuthorizationGuardError(
        "FORBIDDEN",
        "Cannot grant or govern ALL Data Scope without holding ALL Data Scope",
      );
    case DATA_SCOPES.DEPT_AND_CHILD:
      if (anchor?.targetDeptPath !== undefined) {
        if (!anchor.targetDeptPath || !isSubtreeInDataScope(actor, anchor.targetDeptPath)) {
          throw new AuthorizationGuardError(
            "FORBIDDEN",
            "Cannot grant or govern DEPT_AND_CHILD Data Scope anchored outside your governed Department subtree",
          );
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw new AuthorizationGuardError(
          "FORBIDDEN",
          "Cannot grant DEPT_AND_CHILD Data Scope without holding DEPT_AND_CHILD or ALL",
        );
      }
      return;
    case DATA_SCOPES.DEPT:
      if (anchor?.targetDeptId !== undefined) {
        if (
          anchor.targetDeptId === null ||
          !(await isDeptInDataScope(db, actor, anchor.targetDeptId))
        ) {
          throw new AuthorizationGuardError(
            "FORBIDDEN",
            "Cannot grant or govern DEPT Data Scope anchored outside your Department Data Scope",
          );
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT) && !actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw new AuthorizationGuardError(
          "FORBIDDEN",
          "Cannot grant DEPT Data Scope without holding DEPT, DEPT_AND_CHILD, or ALL",
        );
      }
      return;
    case DATA_SCOPES.CUSTOM: {
      const outOfScopeDeptId = await findFirstOutOfScopeDeptId(db, actor, targetCustomDeptIds);
      if (outOfScopeDeptId !== null) {
        throw new AuthorizationGuardError(
          "FORBIDDEN",
          `Cannot grant or govern CUSTOM Data Scope for out-of-scope department ${outOfScopeDeptId}`,
        );
      }
      return;
    }
    case DATA_SCOPES.SELF:
      if (actor.dataScopes.length === 0) {
        throw new AuthorizationGuardError("FORBIDDEN", "Actor has no active Data Scope");
      }
      if (anchor?.targetUserId !== undefined && anchor.targetUserId !== actor.userId) {
        const hasDeptAuthority =
          anchor.targetDeptId !== undefined &&
          anchor.targetDeptId !== null &&
          (await isDeptInDataScope(db, actor, anchor.targetDeptId));
        if (!hasDeptAuthority) {
          throw new AuthorizationGuardError(
            "FORBIDDEN",
            "Cannot grant or govern another user's SELF Data Scope without department-level authority",
          );
        }
      }
      return;
  }
}

/**
 * Anti-privilege-escalation guard for User governance mutations (`update`, `updateStatus`,
 * `resetPassword`, `impersonate`, `remove`): ensures `actor` cannot govern a target User
 * holding Super Admin status, broader Permissions, or broader effective Data Scope than `actor`.
 */
export async function assertCanGovernTargetUser(
  db: DbSelectable,
  actor: AuthzSnapshot,
  target: AuthzSnapshot,
  options: { isImpersonation?: boolean } = {},
): Promise<void> {
  assertCanMutateTargetUser(actor, target.isSuperAdmin, options);

  if (actor.isSuperAdmin) {
    return;
  }

  assertPermissionsWithinActorScope(actor, target.permissions);

  for (const rule of target.dataScopes) {
    await assertDataScopeWithinActorScope(db, actor, rule.dataScope, rule.customDeptIds, {
      targetDeptId: target.deptId,
      targetDeptPath: target.deptPath,
      targetUserId: target.userId,
    });
  }
}
