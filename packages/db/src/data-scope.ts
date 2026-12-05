import {
  type AuthzSnapshot,
  DATA_SCOPES,
  type DataScope,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

import type { Database } from "./client";
import { sysDepartments } from "./schema/departments";

export interface DataScopeColumns {
  deptId: PgColumn;
  createdBy: PgColumn;
}

export class AuthorizationGuardError extends Error {
  readonly code: "FORBIDDEN" | "CONFLICT" | "VALIDATION_ERROR";

  constructor(code: "FORBIDDEN" | "CONFLICT" | "VALIDATION_ERROR", message: string) {
    super(message);
    this.name = "AuthorizationGuardError";
    this.code = code;
  }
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
    clauses.push(
      sql`${cols.deptId} IN (SELECT ${sysDepartments.id} FROM ${sysDepartments} WHERE ${sysDepartments.path} <@ ${authz.deptPath}::ltree)`,
    );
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
 * Checks whether a target Department ID is writable/reachable within an operator's Data Scope
 * (used when creating Users in a Department, transferring Users, or configuring `CUSTOM` Roles).
 */
export async function isDeptInDataScope(
  db: Database,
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
 */
export async function assertDataScopeWithinActorScope(
  db: Database,
  actor: AuthzSnapshot,
  targetScope: DataScope,
  targetCustomDeptIds: readonly number[] = [],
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
        "Cannot grant ALL Data Scope without holding ALL Data Scope",
      );
    case DATA_SCOPES.DEPT_AND_CHILD:
      if (!actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw new AuthorizationGuardError(
          "FORBIDDEN",
          "Cannot grant DEPT_AND_CHILD Data Scope without holding DEPT_AND_CHILD or ALL",
        );
      }
      return;
    case DATA_SCOPES.DEPT:
      if (!actorScopes.has(DATA_SCOPES.DEPT) && !actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw new AuthorizationGuardError(
          "FORBIDDEN",
          "Cannot grant DEPT Data Scope without holding DEPT, DEPT_AND_CHILD, or ALL",
        );
      }
      return;
    case DATA_SCOPES.CUSTOM: {
      for (const deptId of targetCustomDeptIds) {
        const allowed = await isDeptInDataScope(db, actor, deptId);
        if (!allowed) {
          throw new AuthorizationGuardError(
            "FORBIDDEN",
            `Cannot grant CUSTOM Data Scope for out-of-scope department ${deptId}`,
          );
        }
      }
      return;
    }
    case DATA_SCOPES.SELF:
      if (actor.dataScopes.length === 0) {
        throw new AuthorizationGuardError("FORBIDDEN", "Actor has no active Data Scope");
      }
      return;
  }
}
