import {
  type DbSelectable,
  filterDeptIdsInDataScope,
  isDeptInDataScope,
  isSubtreeInDataScope,
} from "@workspace/db";
import { type AuthzSnapshot, DATA_SCOPES, type DataScope } from "@workspace/shared";

import { DomainError } from "../../lib/errors";

export interface TargetScopeAnchor {
  targetDeptId?: number | null;
  targetDeptPath?: string | null;
  targetUserId?: string;
}

/**
 * Anti-privilege-escalation guard: non-Super-Admins cannot modify, disable, delete, reset password,
 * assign roles to, or impersonate a Super Admin. Nobody may impersonate a Super Admin.
 */
function assertCanMutateTargetUser(
  actor: AuthzSnapshot,
  targetIsSuperAdmin: boolean,
  options: { isImpersonation?: boolean } = {},
): void {
  if (options.isImpersonation && targetIsSuperAdmin) {
    throw DomainError.forbidden("errors.superAdminImpersonation");
  }
  if (targetIsSuperAdmin && !actor.isSuperAdmin) {
    throw DomainError.forbidden("errors.superAdminUserProtected");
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
    throw DomainError.forbidden("errors.scopePermissions", {
      permissions: unauthorized.join(", "),
    });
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
      throw DomainError.forbidden("errors.scopeAll");
    case DATA_SCOPES.DEPT_AND_CHILD:
      if (anchor?.targetDeptPath !== undefined) {
        if (!anchor.targetDeptPath || !isSubtreeInDataScope(actor, anchor.targetDeptPath)) {
          throw DomainError.forbidden("errors.scopeOutsideDepartmentTree");
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw DomainError.forbidden("errors.scopeDepartmentTree");
      }
      return;
    case DATA_SCOPES.DEPT:
      if (anchor?.targetDeptId !== undefined) {
        if (
          anchor.targetDeptId === null ||
          !(await isDeptInDataScope(db, actor, anchor.targetDeptId))
        ) {
          throw DomainError.forbidden("errors.scopeOutsideDepartment");
        }
        return;
      }
      if (!actorScopes.has(DATA_SCOPES.DEPT) && !actorScopes.has(DATA_SCOPES.DEPT_AND_CHILD)) {
        throw DomainError.forbidden("errors.scopeDepartment");
      }
      return;
    case DATA_SCOPES.CUSTOM: {
      const allowed = await filterDeptIdsInDataScope(db, actor, targetCustomDeptIds);
      const outOfScopeDeptId = targetCustomDeptIds.find((id) => !allowed.has(id));
      if (outOfScopeDeptId !== undefined) {
        throw DomainError.forbidden("errors.scopeCustomDepartment", {
          departmentId: outOfScopeDeptId,
        });
      }
      return;
    }
    case DATA_SCOPES.SELF:
      if (actor.dataScopes.length === 0) {
        throw DomainError.forbidden("errors.scopeInactive");
      }
      if (anchor?.targetUserId !== undefined && anchor.targetUserId !== actor.userId) {
        const hasDeptAuthority =
          anchor.targetDeptId !== undefined &&
          anchor.targetDeptId !== null &&
          (await isDeptInDataScope(db, actor, anchor.targetDeptId));
        if (!hasDeptAuthority) {
          throw DomainError.forbidden("errors.scopeOtherUser");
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
